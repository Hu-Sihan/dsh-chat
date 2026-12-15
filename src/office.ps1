param([string]$Job)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.IO.Compression,System.IO.Compression.FileSystem
$utf8=[Text.UTF8Encoding]::new($false)
$q=ConvertFrom-Json -InputObject ([IO.File]::ReadAllText((Join-Path $Job 'request.json')))
$file=Join-Path $Job ('input.'+$q.ext)
function Out-Text($value){[IO.File]::WriteAllText((Join-Path $Job 'result.txt'),$value,$utf8)}
function XML($text){
  $settings=[Xml.XmlReaderSettings]::new()
  $settings.XmlResolver=$null
  $settings.MaxCharactersInDocument=16MB
  $reader=[Xml.XmlReader]::Create([IO.StringReader]::new($text),$settings)
  $x=[Xml.XmlDocument]::new()
  $x.XmlResolver=$null
  $x.PreserveWhitespace=$true
  try{$x.Load($reader)}finally{$reader.Dispose()}
  return $x
}
function Part($path){
  $e=$zip.GetEntry($path)
  if(!$e -or $e.Length -gt 16MB){throw 'Bad part'}
  $r=[IO.StreamReader]::new($e.Open())
  try{return XML $r.ReadToEnd()}finally{$r.Dispose()}
}
function Replace-Part($path,$x){
  $zip.GetEntry($path).Delete()
  $s=$zip.CreateEntry($path).Open()
  try{$x.Save($s)}finally{$s.Dispose()}
}
function Text-Of($n){
  ($n.SelectNodes('.//*[local-name()="t"]')|ForEach-Object {$_.InnerText}) -join ''
}
function Protected-Paragraph($p){
  $p.SelectSingleNode('.//*[local-name()="fldChar" or local-name()="drawing" or local-name()="pict" or local-name()="object" or local-name()="fldSimple" or local-name()="p"]')
}
function Inspect-Word($x){
  $ps=$x.GetElementsByTagName('p',$x.DocumentElement.NamespaceURI)
  if($ps.Count -gt 12000){throw 'Too many paragraphs'}
  $i=0
  $rows=foreach($p in $ps){
    $cell=$p.SelectSingleNode('ancestor::*[local-name()="tc"][1]')
    $pos=if($cell){
      $r=$cell.ParentNode
      " T$($r.ParentNode.SelectNodes('preceding::*[local-name()="tbl"]').Count+1)R$($r.SelectNodes('preceding-sibling::*[local-name()="tr"]').Count+1)C$($cell.SelectNodes('preceding-sibling::*[local-name()="tc"]').Count+1)"
    }
    $flag=if(Protected-Paragraph $p){' [READ_ONLY]'}
    "P$i$pos$flag : $(Text-Of $p)"
    $i++
  }
  Out-Text ($rows -join [Environment]::NewLine)
}
function Edit-Word($x){
  $ns=$x.DocumentElement.NamespaceURI
  $ps=$x.GetElementsByTagName('p',$ns)
  foreach($edit in $q.edits){
    $p=$ps.Item([int]$edit.target.Substring(1))
    if(!$p){throw "MISSING_PARAGRAPH:$($edit.target)"}
    if(Protected-Paragraph $p){throw "PROTECTED_PARAGRAPH:$($edit.target)"}
    $texts=$p.GetElementsByTagName('t',$ns)
    if(!$texts.Count){
      $run=$p.AppendChild($x.CreateElement('w','r',$ns))
      [void]$run.AppendChild($x.CreateElement('w','t',$ns))
    }
    foreach($t in $texts){$t.InnerText=''}
    $first=$texts.Item(0)
    [void]$first.SetAttribute('xml:space','preserve')
    $first.InnerText=$edit.value
  }
}
function Col($a){
  $c=0
  foreach($l in ($a -replace '[0-9]','').ToCharArray()){$c=$c*26+[int]$l-64}
  return $c
}
function Update-Cell($x,$e){
  $n=[int]($e.target -replace '[A-Z]','')
  $col=Col $e.target
  if($col -gt 16384 -or $n -gt 1048576){throw 'Outside sheet'}
  $sheet=$x.DocumentElement
  $ns=$sheet.NamespaceURI
  if($sheet.sheetProtection){throw 'Protected sheet'}
  foreach($m in $sheet.mergeCells.mergeCell){
    if(!$m){continue}
    $a,$b=$m.ref.Split(':')
    if($e.target -ne $a -and $col -ge (Col $a) -and $col -le (Col $b) -and
      $n -ge [int]($a -replace '[A-Z]','') -and $n -le [int]($b -replace '[A-Z]','')){throw 'Use merged anchor'}
  }
  $data=$sheet.SelectSingleNode('*[local-name()="sheetData"]')
  $row=$data.SelectSingleNode("*[local-name()='row' and @r='$n']")
  if(!$row){
    $before=$data.SelectSingleNode("*[local-name()='row' and number(@r)>$n]")
    $row=$data.InsertBefore($x.CreateElement('row',$ns),$before)
    $row.SetAttribute('r',[string]$n)
  }
  $cell=$row.SelectSingleNode("*[local-name()='c' and @r='$($e.target)']")
  if(!$cell){
    $before=$row.c|Where-Object {$_ -and (Col $_.r) -gt $col}|Select-Object -First 1
    $cell=$row.InsertBefore($x.CreateElement('c',$ns),$before)
    $cell.SetAttribute('r',$e.target)
  }
  if($cell.SelectSingleNode('*[local-name()="f"]')){throw 'Formula cell'}
  while($cell.HasChildNodes){[void]$cell.RemoveChild($cell.FirstChild)}
  if($e.value -is [string]){
    $cell.SetAttribute('t','inlineStr')
    $t=$cell.AppendChild($x.CreateElement('is',$ns)).AppendChild($x.CreateElement('t',$ns))
    [void]$t.SetAttribute('xml:space','preserve')
    $t.InnerText=$e.value
  }else{
    $cell.SetAttribute('t','n')
    $cell.AppendChild($x.CreateElement('v',$ns)).InnerText=$e.value.ToString([Globalization.CultureInfo]::InvariantCulture)
  }
  $row.RemoveAttribute('spans')
  if($sheet.dimension -is [Xml.XmlElement]){[void]$sheet.RemoveChild($sheet.dimension)}
}
function Workbook{
  $book=Part 'xl/workbook.xml'
  $rels=Part 'xl/_rels/workbook.xml.rels'
  $strings=@()
  if($zip.GetEntry('xl/sharedStrings.xml')){
    $strings=@(foreach($s in (Part 'xl/sharedStrings.xml').DocumentElement.si){Text-Of $s})
  }
  $count=0
  $lines=foreach($sheet in $book.DocumentElement.sheets.sheet){
    $id=$sheet.GetAttribute('id','http://schemas.openxmlformats.org/officeDocument/2006/relationships')
    $dest=($rels.DocumentElement.Relationship|Where-Object {$_.Id -eq $id}).Target
    if($dest -notmatch '^(?:/xl/)?worksheets/[\w.-]+\.xml$'){throw 'Unsupported worksheet'}
    $path='xl/'+($dest -replace '^/xl/','')
    $x=Part $path
    if($q.action -eq 'inspect'){
      "Sheet: $($sheet.name)"
      foreach($merge in $x.DocumentElement.mergeCells.mergeCell){if($merge){"merge $($merge.ref)"}}
      foreach($c in $x.GetElementsByTagName('c',$x.DocumentElement.NamespaceURI)){
        if(++$count -gt 16000){throw 'Too many cells'}
        $v=if($c.t -eq 's'){$strings[[int]$c.v]}elseif($c.t -eq 'inlineStr'){Text-Of $c}else{$c.v}
        if($null -ne $c.f){$v="[formula] $v"}
        "$($c.r): $v"
      }
    }else{
      $dirty=$false
      foreach($e in $q.edits){
        if($e.sheet -cne $sheet.name){continue}
        Update-Cell $x $e
        $dirty=$true
        $count++
      }
      if($dirty){Replace-Part $path $x}
    }
  }
  if($q.action -eq 'inspect'){Out-Text ($lines -join [Environment]::NewLine)}
  elseif($count -ne $q.edits.Count){throw 'Unknown sheet'}
}

function Draw-Chart{
  Add-Type -AssemblyName System.Drawing
  $series=$q.chart.points
  $n=$series.Count
  $w=[int][Math]::Max(1120,($n*110+180))
  $img=[Drawing.Bitmap]::new($w,680)
  $g=[Drawing.Graphics]::FromImage($img)
  $navy=[Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml('#18324B'))
  $teal=[Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml('#067F82'))
  $muted=[Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml('#54697D'))
  $line=[Drawing.Pen]::new($teal,5)
  $title=[Drawing.Font]::new('Microsoft YaHei',23,[Drawing.FontStyle]::Bold)
  $font=[Drawing.Font]::new('Microsoft YaHei',14)
  $fmt=[Drawing.StringFormat]::new()
  $fmt.Alignment='Center'
  $fmt.Trimming='EllipsisCharacter'
  try{
    $g.Clear([Drawing.Color]::White)
    $g.SmoothingMode='AntiAlias'
    $g.TextRenderingHint='AntiAliasGridFit'
    $g.DrawString($q.chart.title,$title,$navy,[Drawing.RectangleF]::new(44,30,($w-88),84))
    $low=0.0;$high=0.0
    foreach($p in $series){$low=[Math]::Min($low,[double]$p.value);$high=[Math]::Max($high,[double]$p.value)}
    if($high -eq $low){$high=1.0}
    $scale=390.0/($high-$low)
    $zero=535+$low*$scale
    $step=($w-180)/$n
    for($j=0;$j -le 4;$j++){
      $v=$low+($high-$low)*$j/4
      $y=535-390*$j/4
      $g.DrawLine([Drawing.Pens]::Gainsboro,126,$y,($w-54),$y)
      $g.DrawString(('{0:G5}' -f $v),$font,$muted,22,($y-15))
    }
    $g.DrawLine([Drawing.Pens]::SlateGray,126,$zero,($w-54),$zero)
    for($j=0;$j -lt $n;$j++){
      $p=$series[$j]
      $x=126+$step*($j+0.5)
      $y=$zero-$p.value*$scale
      if($q.chart.kind -eq 'line'){
        if($j){$g.DrawLine($line,$prevX,$prevY,$x,$y)}
        $prevX=$x;$prevY=$y
        $g.FillEllipse($teal,($x-7),($y-7),14,14)
      }else{
        $bw=[Math]::Min(138.0,$step*0.58)
        $g.FillRectangle($teal,($x-$bw/2),[Math]::Min($zero,$y),$bw,[Math]::Abs($zero-$y))
      }
      $ty=if($p.value -lt 0){$y+10}else{$y-43}
      $amount=if([Math]::Abs([double]$p.value) -ge 1e7 -or ($p.value -ne 0 -and [Math]::Abs([double]$p.value) -lt 0.01)){'{0:G4}' -f $p.value}else{'{0:0.##}' -f $p.value}
      $g.DrawString($amount,$font,$navy,[Drawing.RectangleF]::new(($x-$step/2),$ty,$step,36),$fmt)
      $g.DrawString($p.label,$font,$muted,[Drawing.RectangleF]::new(($x-$step/2),593,$step,70),$fmt)
    }
    $img.Save((Join-Path $Job 'result.png'),[Drawing.Imaging.ImageFormat]::Png)
  }finally{foreach($r in $fmt,$font,$title,$line,$muted,$teal,$navy,$g,$img){$r.Dispose()}}
}
if($q.action -eq 'chart'){Draw-Chart;exit 0}
function Render-Word{
  $word=New-Object -ComObject Word.Application
  try{
    $word.Visible=$false
    $word.DisplayAlerts=0
    $word.AutomationSecurity=3
    if($q.action -eq 'convert_pdf'){
      $view=$word.ProtectedViewWindows.Open($file,$false,'',$false,$false)
      try{$raw=$view.Document.Content.WordOpenXML}finally{$view.Close()}
      # Never enable editing in the uploaded document. Reject active parts before importing the layout.
      $checked=XML $raw
      if($checked.SelectSingleNode('//*[@TargetMode="External" or local-name()="object" or local-name()="altChunk" or local-name()="control"]') -or
        $raw -match 'vbaProject|oleObject|DDEAUTO|INCLUDETEXT|INCLUDEPICTURE|DATABASE\s|attachedTemplate'){throw 'Active content'}
      foreach($field in $checked.SelectNodes('//*[local-name()="instrText" or local-name()="fldSimple"]')){
        if($field.InnerText.Trim() -notmatch '^(PAGE|NUMPAGES|SECTIONPAGES|DATE|TIME)(\s|$)'){throw 'Unsupported field'}
      }
    }
    $d=$word.Documents.Add()
    try{
      if($q.action -eq 'convert_pdf'){$d.Content.InsertXML($raw)}
      else{
        $lines=$q.content -split '\r?\n'
        if($lines.Count -gt 3000){throw 'Too many paragraphs'}
        $d.Content.Text=($lines -replace '^#{1,3} +','') -join [char]13
        for($i=0;$i -lt $lines.Count;$i++){
          if($lines[$i] -match '^(#{1,3}) '){$d.Paragraphs.Item($i+1).Range.Style=-1-$Matches[1].Length}
        }
      }
      if($q.format -eq 'pdf'){$d.ExportAsFixedFormat((Join-Path $Job 'result.pdf'),17,$false,0,0,1,1,0,$false)}
      else{
        $d.RemoveDocumentInformation(99)
        $d.SaveAs2((Join-Path $Job 'result.docx'),16,$false,'',$false,'',$false)
      }
    }finally{$d.Close(0)}
  }finally{$word.Quit(0)}
}
if($q.action -in 'create','convert_pdf'){Render-Word;exit 0}
$mode=[IO.Compression.ZipArchiveMode]::Read
if($q.action -eq 'edit_office'){$mode=[IO.Compression.ZipArchiveMode]::Update}
$zip=[IO.Compression.ZipFile]::Open($file,$mode)
try{
  if($zip.Entries.Count -gt 2048){throw 'Too many entries'}
  $total=0
  foreach($e in $zip.Entries){
    $total+=$e.Length
    if($total -gt 64MB -or $e.FullName -match 'vbaProject|/activeX/|/embeddings/|/externalLinks/'){throw 'Unsupported archive'}
  }
  if($q.ext -eq 'xlsx'){Workbook}
  else{
    $x=Part 'word/document.xml'
    if($q.action -eq 'inspect'){Inspect-Word $x}
    else{Edit-Word $x;Replace-Part 'word/document.xml' $x}
  }
}finally{$zip.Dispose()}

# DSH Chat

DSH NEXT 的 Chat 布局插件。使用原生会话、工作区、轨迹、统计和附件池；提供 Chat / Work 切换、消息编辑、分支树与轮次导航。当前版本：0.32.0-alpha.1。

## 通过 GitHub 安装

在 DSH NEXT 的插件管理界面添加 Git 地址：

```text
https://github.com/Hu-Sihan/dsh-chat.git
```

仓库随附构建好的 `src/client.js`，安装不依赖本地构建。需要固定版本时可在 Git 地址后添加 `#提交SHA`。不要同时注册两个来源的同名插件。测试使用隔离环境，宿主版本差异可能影响客户端插槽。

## 更新后打不开 Chat 设置？

更新时，桌面界面有时比宿主服务更早加载。读取设置时插件会短暂重试，添加、移除和保存操作不会自动重发。若提示“设置接口尚未加载”，请先点击“重试”；仍然失败时，从系统托盘完全退出 DSH NEXT 再打开。关闭窗口可能只会最小化到托盘。无需修改账号权限。

## Chat 设置

- 打开 **设置 → Chat 设置**。内置 `explain`、`translate` 只读。手工输入提示词或导入 SKILL.md，确认内容后添加。只读取正文，不执行脚本或加载旁边的文件。
- 使用时在第一行写 `#chat:explain` 或 `#chat:自定义标识`，换行输入问题；同一会话后续沿用。首行 `#chat:off` 可关闭。标识用小写英文字母开头，可以含小写字母、数字、短横线。
- 设置保存在宿主 `DSH_HOME/dsh-chat/settings.json`，未配置 DSH_HOME 时使用 `~/.dsh`。只允许本机所有者操作。新对话临时暂存目录留空时为 DSH 默认工作区的 `.dsh/chat`，也可指定本机绝对路径。

## 处理附件

在 Chat 中附上文件，并明确提出要求，例如“按行去重并输出文件”“格式化这个 JSON”“把文本中的 apple 替换为 orange 并导出”。需使用支持工具调用的模型。每轮最多 5 个选定附件；同一附件本轮只能阅读或处理一次。支持提取文本、整行去重、排序、字面替换及 JSON 格式化。纯文本转换限 UTF-8、128 KiB，不会把截断的文本当成完整输出。复杂文档依赖客户端可用的解码器。

会话处理使用所属工作区的 `.dsh/chat`。每次写入都使用独立临时子目录，提交到 `.dsh/attachments/v1` 后立即清理，失败或取消时也执行清理，不清空整个目录。结果通过 `attach://` 链接返回。不会给模型开放通用磁盘路径、工作区工具或 shell。

## 从源码构建

Node.js 24.9+，在仓库根目录执行：

```sh
npm install
npm --prefix demo install --omit=dev
npm run build
npm test
npm pack
```

`client/` 为 DSH 界面接入；`demo/src/` 是定制的消息及输入组件；`src/*.mjs` 为宿主逻辑；`skills/` 为内置技能。修改后请重新构建再打包。桌面集成测试需要独立的 DSH NEXT 测试环境，不读取日常会话。

前端包含 DeepSeek Chat Demo 的修改版本，原始许可见 [demo/LICENSE](demo/LICENSE)。构建脚本将第三方依赖声明嵌入客户端。

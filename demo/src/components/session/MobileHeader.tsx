import { IconMenuOutline20 } from '../base/icons.js'
import { useTranslate } from '../../i18n/index.js'
import { IconButton } from '../base/IconButton.js'
import { openSidebar } from '../../bridge.js'
import styles from './MobileHeader.module.css'

/** 移动端只显示边栏入口与标题。新建对话由 DSH 负责。 */
export const MobileHeader = ({ title }: { title?: string }) => {
  const t = useTranslate()
  return (
    <div className={styles.header}>
      <IconButton
        size="xl"
        tone="primary"
        icon={<IconMenuOutline20 />}
        aria-label={t('expandSiderbarButton')}
        onClick={openSidebar}
      />
      {title !== undefined && <div className={styles.title}>{title}</div>}
    </div>
  )
}

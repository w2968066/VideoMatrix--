import { cn } from '../lib/utils'
import { usePrivacy } from '../privacy'
import { PrivatePathInput } from './PrivacyControl'

// ─── Asset type icons ─────────────────────────────────────────────────────────
export const AssetIcons = {
  hook: (
    // lightning bolt — "hook" grabs the viewer
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M13 2L4.5 14h6L11 22l8.5-12h-6L13 2z" />
    </svg>
  ),
  body: (
    // film strip — "body" is the bulk material
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="5" width="18" height="14" rx="1.5" />
      <path d="M3 9h2M3 13h2M3 17h2M19 9h2M19 13h2M19 17h2M9 5v14M15 5v14" />
    </svg>
  ),
  bgm: (
    // wave + note
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 18V6l9-2v12" />
      <circle cx="7" cy="18" r="2.5" />
      <circle cx="16" cy="16" r="2.5" />
    </svg>
  ),
  voice: (
    // microphone
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0014 0M12 18v3M9 21h6" />
    </svg>
  ),
  srt: (
    // text lines (subtitle)
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="5" width="18" height="14" rx="1.5" />
      <path d="M6 11h6M6 15h12M14 11h4" />
    </svg>
  ),
  watermark: (
    // image with sparkle
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M3 16l5-5 5 5 3-3 5 5" />
      <circle cx="9" cy="9" r="1.4" />
    </svg>
  ),
  output: (
    // folder with arrow
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" />
      <path d="M12 12v5m0 0l-2-2m2 2l2-2" />
    </svg>
  ),
}

// ─── Card ─────────────────────────────────────────────────────────────────────
import { FeatureHelp } from './FeatureHelp'

interface AssetCardProps {
  kind: keyof typeof AssetIcons
  label: string
  inputLabel?: string
  value: string
  count?: number
  required?: boolean
  onBrowse: () => void
  onChange: (value: string) => void
  onOpen?: () => void
  onClear?: () => void
  pickAction?: string
  secondaryAction?: string
  onSecondaryAction?: () => void
  enabled?: boolean
  onEnabledChange?: (enabled: boolean) => void
  bodyOnly?: boolean
  onBodyOnlyChange?: (enabled: boolean) => void
}

export function AssetCard({ kind, label, inputLabel, value, count, required, onBrowse, onChange, onOpen, onClear, pickAction = '浏览', secondaryAction, onSecondaryAction, enabled, onEnabledChange, bodyOnly, onBodyOnlyChange }: AssetCardProps) {
  const privacy = usePrivacy(state => state.enabled)
  const filled = !!value

  return (
    <div
      className={cn(
        'group relative overflow-hidden rounded-[6px] transition-colors',
        filled
          ? 'border border-accent/28 bg-foreground/[0.025]'
          : 'border border-border/[0.07] bg-foreground/[0.012]',
        'hover:border-accent/45'
      )}
    >
      <div className="flex items-center gap-1.5 px-2 py-1">
        <button
          type="button"
          onClick={onOpen}
          disabled={privacy || !filled || !onOpen}
          title={filled ? '打开路径' : undefined}
          className={cn(
            'w-6 h-6 rounded-[4px] flex items-center justify-center shrink-0 transition-colors disabled:cursor-not-allowed disabled:opacity-40',
            filled
              ? 'bg-accent/12 text-accent ring-1 ring-inset ring-accent/22 hover:bg-accent/20'
              : 'bg-foreground/[0.03] text-muted-foreground',
            (!filled || !onOpen) && 'cursor-default'
          )}
        >
          <span className="w-[14px] h-[14px] block">{AssetIcons[kind]}</span>
        </button>
        <span className="w-[104px] shrink-0 inline-flex items-center whitespace-nowrap text-[11px] text-foreground/85">
          {label}
          {['bgm', 'voice', 'srt', 'watermark'].includes(kind) && <span className="ml-1 text-[9px] text-accent">可选</span>}
          <FeatureHelp topic={kind} title={kind === 'bgm' && label === 'BGM' ? 'BGM 配乐' : label} />
          {required && !filled && <span className="ml-1 text-hot/85">必填</span>}
        </span>
        <PrivatePathInput
          aria-label={inputLabel || (kind === 'bgm' ? 'BGM 路径' : label)}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          title={value}
          placeholder={`${pickAction}或粘贴路径`}
          className="h-7 min-w-0 flex-1 rounded-[4px] border border-border/[0.10] bg-background-elev px-2.5 font-mono text-[11px] text-foreground outline-none placeholder:text-muted-foreground/55 focus:border-accent/70"
        />
        {filled && count !== undefined && (
          <span className="w-12 shrink-0 text-right font-mono text-[10px] tabular-nums text-accent/90">
            {count} 文件
          </span>
        )}
        <button
          type="button"
          onClick={onBrowse}
          disabled={privacy}
          title={privacy ? '关闭隐私模式后可浏览路径' : undefined}
          className="h-7 shrink-0 rounded-[4px] border border-border/[0.08] bg-foreground/[0.015] px-3 text-[11px] text-foreground/85 hover:border-accent/50 hover:text-accent disabled:cursor-not-allowed disabled:opacity-40"
        >
          {pickAction}
        </button>
        {secondaryAction && onSecondaryAction && (
          <button
            type="button"
            onClick={onSecondaryAction}
            disabled={privacy}
            className="h-7 shrink-0 rounded-[4px] border border-border/[0.08] bg-foreground/[0.015] px-3 text-[11px] text-foreground/85 hover:border-accent/50 hover:text-accent disabled:cursor-not-allowed disabled:opacity-40"
          >
            {secondaryAction}
          </button>
        )}
        {enabled !== undefined && onEnabledChange && (
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            onClick={() => onEnabledChange(!enabled)}
            title={enabled ? '字幕已开启，点击关闭' : '字幕已关闭，点击开启'}
            className={cn(
              'h-7 w-[44px] shrink-0 rounded-[4px] border px-1.5 text-[9px] font-semibold transition-colors',
              enabled
                ? 'border-accent/55 bg-accent/12 text-accent'
                : 'border-border/[0.08] bg-foreground/[0.015] text-muted-foreground'
            )}
          >
            {enabled ? '已开启' : '已关闭'}
          </button>
        )}
        {bodyOnly !== undefined && onBodyOnlyChange && (
          <button
            type="button"
            role="switch"
            aria-checked={bodyOnly}
            disabled={kind === 'bgm' && !value.trim()}
            onClick={() => onBodyOnlyChange(!bodyOnly)}
            title={bodyOnly ? '当前仅作用于 Body，点击后改为全片生效' : '当前全片生效，点击后仅作用于 Body'}
            className={cn(
              'h-7 w-[52px] shrink-0 rounded-[4px] border px-1.5 text-[9px] font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed',
              bodyOnly
                ? 'border-accent/55 bg-accent/12 text-accent'
                : 'border-border/[0.08] bg-foreground/[0.015] text-muted-foreground'
            )}
          >
            {bodyOnly ? 'Body 开' : 'Body 关'}
          </button>
        )}
        {filled && onClear && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onClear() }}
            disabled={privacy}
            className="h-7 shrink-0 rounded-[4px] border border-border/[0.07] bg-foreground/[0.01] px-2.5 text-[11px] text-muted-foreground hover:border-hot/40 hover:text-hot disabled:cursor-not-allowed disabled:opacity-40"
            aria-label="清除"
          >
            清除
          </button>
        )}
      </div>
    </div>
  )
}

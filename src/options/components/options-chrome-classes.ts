import { OPTIONS_REDUCED_MOTION_SURFACE_CLASS } from './options-motion-classes.js'

export const optionsHeaderClass =
  'options-header sticky top-0 z-20 col-[1] row-[1] grid h-32 w-[244px] min-w-0 content-start gap-3 m-0 bg-ds-app px-4 pt-4 pb-0 shadow-none pointer-events-auto max-[1180px]:w-[220px] max-[920px]:z-40 max-[920px]:mx-auto max-[920px]:h-auto max-[920px]:w-full max-[920px]:grid-cols-[minmax(0,1fr)_auto] max-[920px]:items-center max-[920px]:border-b max-[920px]:border-ds-border-subtle max-[920px]:bg-ds-page max-[920px]:px-0 max-[920px]:py-3'

export const optionsSidebarClass =
  'options-sidebar sticky top-0 z-[9] isolate self-stretch h-auto w-full max-w-[244px] max-[1180px]:max-w-[220px] min-h-screen max-h-screen mt-0 pt-36 pr-2 pb-5 pl-4 overflow-auto bg-ds-app border-0 pointer-events-auto rounded-none shadow-none max-[920px]:hidden'

export const optionsMobileSidebarClass =
  'options-sidebar options-mobile-sidebar relative isolate h-full w-full min-w-0 overflow-y-auto overscroll-contain bg-ds-app px-3 pb-8 pt-3 [scrollbar-gutter:stable]'

export const optionsBrandClassBase =
  'options-brand curator-motion-chip inline-flex min-h-12 min-w-0 items-center gap-3 py-1 outline-none max-[920px]:min-h-0 max-[920px]:py-0'

export const optionsBrandMarkClass =
  'options-brand-mark size-9 flex-none overflow-hidden rounded-ds-sm border border-ds-border-subtle bg-ds-surface-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] transition-[border-color,transform] duration-ds-standard ease-ds-standard max-[920px]:size-9'

export const optionsBrandMarkImageClass =
  'block h-full w-full object-cover [filter:grayscale(1)_contrast(1.1)_brightness(0.94)] transition-[filter,opacity] duration-ds-standard ease-ds-standard'

export const optionsBrandCopyClass =
  'min-w-0 flex flex-col gap-1 [font-family:var(--font-sans)]'

export const optionsSidebarLabelClass =
  'm-0 px-2.5 [font-family:var(--font-sans)] text-[11px] font-medium leading-4 tracking-[0.06em] text-ds-text-muted/85 max-[920px]:px-0 max-[920px]:[overflow-wrap:anywhere]'

export const navGroupClass = 'relative z-[1] grid min-w-0 gap-1.5'

export const navClass =
  'grid grid-cols-[minmax(0,1fr)] justify-stretch gap-1 max-[920px]:grid-cols-[repeat(auto-fit,minmax(148px,1fr))] max-[760px]:grid-cols-[minmax(0,1fr)]'

export const navCollapsibleClass =
  'options-nav-disclosure grid min-w-0 max-[920px]:w-full'

export const navLinkClass = [
  'options-nav-link relative z-[1] flex min-h-[36px] w-full items-center justify-start gap-2.5 overflow-hidden rounded-ds-sm border border-transparent bg-transparent px-2.5 py-0',
  '[font-family:var(--font-sans)] text-[13px] font-medium text-left text-ds-text-secondary',
  'outline-none focus-visible:shadow-ds-focus focus-visible:text-ds-text-primary',
  '[&[aria-current=page]]:bg-transparent [&[aria-current=page]]:font-[550] [&[aria-current=page]]:text-ds-text-primary [&[aria-current=page]]:shadow-none [&[aria-current=page]]:transform-none [&[aria-current=page]]:hover:bg-transparent',
  'max-[920px]:min-h-10 max-[920px]:[overflow-wrap:anywhere] max-[920px]:transform-none',
  'max-[920px]:hover:transform-none max-[920px]:focus-visible:transform-none max-[920px]:active:transform-none max-[920px]:[&[aria-current=page]]:transform-none',
  'max-[760px]:bg-transparent'
].join(' ')

export const navActiveIndicatorClass =
  'options-nav-active-indicator options-nav-selection pointer-events-none absolute left-0 top-0 z-[0] rounded-ds-sm opacity-0'

export const navSubIndicatorClass =
  'options-nav-sub-indicator options-nav-selection pointer-events-none absolute left-0 top-0 z-[0] rounded-ds-sm'

export const navSublistClass = [
  'options-nav-sublist relative isolate grid gap-1 ml-4 mt-1 pl-2.5 border-l border-ds-border-subtle',
  'max-[920px]:ml-0 max-[920px]:mt-2 max-[920px]:border-l-0'
].join(' ')

export const navGroupTriggerClass =
  'options-nav-trigger t-acc-head relative flex items-center gap-2.5 min-h-[36px] max-[920px]:min-h-10 w-full cursor-pointer justify-start font-medium rounded-ds-sm border border-transparent bg-transparent px-2.5 py-0 text-left text-[13px] text-ds-text-secondary no-underline outline-none focus-visible:shadow-ds-focus focus-visible:text-ds-text-primary [font-family:var(--font-sans)] max-[920px]:[overflow-wrap:anywhere] max-[920px]:[writing-mode:horizontal-tb]'

export const navSubitemClass = [
  'flex min-h-8 w-full items-center justify-start gap-2 pl-3 text-left font-medium text-ds-text-secondary',
  'focus-visible:text-ds-text-primary',
  '[&[aria-current=page]]:font-[550] [&[aria-current=page]]:text-ds-text-primary',
  'max-[920px]:w-full max-[920px]:pl-3 max-[920px]:[overflow-wrap:anywhere] max-[920px]:[writing-mode:horizontal-tb]'
].join(' ')

export const navLinkIconClass =
  'options-nav-icon inline-grid size-4 shrink-0 place-items-center text-ds-text-muted'

export const navLinkLabelClass =
  'options-nav-label inline-grid min-w-0 grid-cols-[minmax(0,1fr)] items-center'

export const navLinkLabelTextClass =
  'options-nav-label-text col-start-1 row-start-1 min-w-0 truncate max-[920px]:whitespace-normal'

export const optionsMobileNavTriggerClass =
  'options-mobile-nav-trigger !hidden col-[2] row-[1] max-[920px]:!inline-flex'

export const optionsMobileNavOverlayClass =
  'options-mobile-nav fixed inset-0 z-[90] hidden max-[920px]:block'

export const optionsMobileNavBackdropClass =
  'options-mobile-nav-backdrop fixed inset-0 bg-ds-overlay'

export const optionsMobileNavPanelClass =
  'options-mobile-nav-panel origin-left fixed inset-y-0 left-0 flex w-[min(86vw,340px)] max-w-full flex-col overflow-hidden border-r border-ds-border bg-ds-app text-ds-text-primary shadow-ds-dialog'

export const optionsMobileNavHeaderClass =
  'flex h-[70px] min-h-[70px] items-center justify-between border-b border-ds-border-subtle px-4'

export const optionsMobileNavTitleClass =
  'm-0 text-[15px] font-semibold leading-none tracking-[0] text-ds-text-primary'

export const optionsMobileNavCloseClass =
  'size-10 min-h-10 min-w-10 p-0'

export const optionsSkipLinkClass =
  'fixed left-4 top-4 z-[100] -translate-y-[160%] rounded-ds-sm border border-ds-border-hover bg-ds-surface-2 px-3 py-2 text-[13px] font-semibold text-ds-text-primary shadow-ds-dialog transition-transform duration-ds-fast ease-ds-standard focus-visible:translate-y-0 focus-visible:shadow-ds-focus motion-reduce:transition-none motion-reduce:[transform:none]'

export const optionsLayoutClass =
  'grid h-screen min-h-0 w-full min-w-0 grid-cols-[244px_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] items-stretch relative z-[1] gap-0 m-0 bg-ds-page pointer-events-none [grid-column:1/-1] [grid-row:1] max-[1180px]:grid-cols-[220px_minmax(0,1fr)] max-[920px]:h-auto max-[920px]:w-full max-[920px]:grid-cols-[minmax(0,1fr)] max-[920px]:mx-auto max-[920px]:pointer-events-auto max-[760px]:max-w-full'

export const optionsMainClass =
  'options-main-scroll relative z-[1] flex flex-col h-screen min-h-screen w-full max-w-none min-w-0 overflow-x-hidden overflow-y-auto p-[32px_clamp(32px,4.5vw,72px)_72px] pt-[clamp(36px,4vw,56px)] pointer-events-auto [grid-column:2] [grid-row:1] [scrollbar-gutter:stable] bg-ds-page max-[920px]:[grid-column:1] max-[920px]:[grid-row:1] max-[920px]:h-auto max-[920px]:min-h-0 max-[920px]:overflow-visible max-[920px]:p-[24px_0_0] max-[760px]:max-w-full'

export const optionsShellClassBase = [
  'options-shell relative isolate grid h-screen min-h-screen grid-cols-[244px_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] overflow-hidden bg-ds-page [background-image:none] p-0 [font-family:var(--font-sans)] text-ds-text-primary [line-break:strict] [hanging-punctuation:allow-end] [text-spacing-trim:trim-start] [text-autospace:normal] [&_:where(input,textarea,select,button,code,kbd,pre,samp)]:[line-break:auto] [&_:where(input,textarea,select,button,code,kbd,pre,samp)]:[hanging-punctuation:none] [&_:where(input,textarea,select,button,code,kbd,pre,samp)]:[text-spacing-trim:space-all] [&_:where(input,textarea,select,button,code,kbd,pre,samp)]:[text-autospace:no-autospace] max-[1180px]:grid-cols-[220px_minmax(0,1fr)] max-[920px]:block max-[920px]:h-dvh max-[920px]:min-h-dvh max-[920px]:max-h-dvh max-[920px]:overflow-x-hidden max-[920px]:overflow-y-auto max-[920px]:overscroll-contain max-[920px]:[scrollbar-gutter:stable] max-[920px]:p-[0_24px_36px] max-[760px]:w-full max-[760px]:max-w-full max-[760px]:px-4 gap-x-0 justify-stretch',
  '[-webkit-font-smoothing:antialiased] [text-rendering:optimizeLegibility]',
  OPTIONS_REDUCED_MOTION_SURFACE_CLASS
].join(' ')

export const optionsSidebarDividerClass =
  'pointer-events-none fixed top-0 bottom-0 left-[244px] z-[30] w-px bg-[var(--ds-border-subtle)] max-[1180px]:left-[220px] max-[920px]:hidden'

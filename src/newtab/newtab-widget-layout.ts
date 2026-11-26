import { createContext, useContext } from 'react'
import {
  DEFAULT_NEW_TAB_MODULE_PLACEMENT,
  DEFAULT_NEW_TAB_MODULE_SIZE,
  NEW_TAB_MODULE_SETTING_LABELS,
  NEW_TAB_WIDGET_SIZES,
  type NewTabDockModuleSettingKey,
  type NewTabWidgetSize,
  type NewTabWidgetZone
} from './module-settings.js'

export type NewTabWidgetSizeTier = 'compact' | 'standard' | 'wide'

export interface NewTabWidgetSizeLayout {
  size: NewTabWidgetSize
  colSpan: 4 | 6 | 8 | 12
  desktopColSpanClass: string
  tabletColSpanClass: string
  singleMaxWidthClass: string
  widthRatio: number
  barPercent: number
}

export interface NewTabWidgetLayoutProfile {
  key: NewTabDockModuleSettingKey
  label: string
  sizeTier: NewTabWidgetSizeTier
  defaultZone: NewTabWidgetZone
  defaultSize: NewTabWidgetSize
  desktopColSpanClass: string
  tabletColSpanClass: string
  singleMaxWidthClass: string
  defaultRowSpan: number
  placeholderMinHeightClass: string
}

export const NEW_TAB_WIDGET_SIZE_LABELS: Record<NewTabWidgetSize, string> = {
  sm: '窄 (1/3)',
  md: '中 (1/2)',
  lg: '宽 (2/3)',
  full: '通栏'
}

export const NEW_TAB_WIDGET_SIZE_SHORT_LABELS: Record<NewTabWidgetSize, string> = {
  sm: '1/3',
  md: '1/2',
  lg: '2/3',
  full: '通栏'
}

export const NEW_TAB_WIDGET_SIZE_LAYOUTS: Record<NewTabWidgetSize, NewTabWidgetSizeLayout> = {
  sm: {
    size: 'sm',
    colSpan: 4,
    desktopColSpanClass: 'lg:col-span-4',
    tabletColSpanClass: 'md:col-span-3',
    singleMaxWidthClass: 'max-w-[418px]',
    widthRatio: 1 / 3,
    barPercent: 33
  },
  md: {
    size: 'md',
    colSpan: 6,
    desktopColSpanClass: 'lg:col-span-6',
    tabletColSpanClass: 'md:col-span-3',
    singleMaxWidthClass: 'max-w-[634px]',
    widthRatio: 1 / 2,
    barPercent: 50
  },
  lg: {
    size: 'lg',
    colSpan: 8,
    desktopColSpanClass: 'lg:col-span-8',
    tabletColSpanClass: 'md:col-span-6',
    singleMaxWidthClass: 'max-w-[850px]',
    widthRatio: 2 / 3,
    barPercent: 67
  },
  full: {
    size: 'full',
    colSpan: 12,
    desktopColSpanClass: 'lg:col-span-12',
    tabletColSpanClass: 'md:col-span-6',
    singleMaxWidthClass: 'max-w-[1280px]',
    widthRatio: 1,
    barPercent: 100
  }
}

export function getNewTabWidgetSizeLayout(size: NewTabWidgetSize): NewTabWidgetSizeLayout {
  return NEW_TAB_WIDGET_SIZE_LAYOUTS[size]
}

export function resolveWidgetSizeFromWidthRatio(ratio: number): NewTabWidgetSize {
  if (!Number.isFinite(ratio) || ratio < 0.42) {
    return 'sm'
  }
  if (ratio < 0.58) {
    return 'md'
  }
  if (ratio < 0.83) {
    return 'lg'
  }
  return 'full'
}

export function getNextWidgetSize(
  current: NewTabWidgetSize,
  delta: 1 | -1 = 1
): NewTabWidgetSize {
  const index = NEW_TAB_WIDGET_SIZES.indexOf(current)
  const resolved = index < 0 ? 0 : index
  const nextIndex = (resolved + delta + NEW_TAB_WIDGET_SIZES.length) % NEW_TAB_WIDGET_SIZES.length
  return NEW_TAB_WIDGET_SIZES[nextIndex]
}

export const NEW_TAB_WIDGET_ZONE_LABELS: Record<NewTabWidgetZone, string> = {
  above: '书签上方',
  below: '书签下方',
  footer: '窗口底部'
}

export const NEW_TAB_WIDGET_ZONE_SHORT_LABELS: Record<NewTabWidgetZone, string> = {
  above: '上',
  below: '下',
  footer: '底'
}

export const NEW_TAB_WIDGET_ZONE_DROP_HINTS: Record<
  NewTabWidgetZone,
  { idle: string; active: string }
> = {
  above: {
    idle: '拖放到此处 · 书签上方',
    active: '松开以放入书签上方'
  },
  below: {
    idle: '拖放到此处 · 书签下方',
    active: '松开以放入书签下方'
  },
  footer: {
    idle: '拖放到此处 · 窗口底部',
    active: '松开以放入窗口底部'
  }
}

const SIZE_TIER_CONFIG: Record<
  NewTabWidgetSizeTier,
  {
    desktopColSpanClass: string
    tabletColSpanClass: string
    singleMaxWidthClass: string
    defaultRowSpan: number
    placeholderMinHeightClass: string
  }
> = {
  compact: {
    desktopColSpanClass: 'lg:col-span-4',
    tabletColSpanClass: 'md:col-span-3',
    singleMaxWidthClass: 'max-w-[460px]',
    defaultRowSpan: 20,
    placeholderMinHeightClass: 'min-h-[120px]'
  },
  standard: {
    desktopColSpanClass: 'lg:col-span-4',
    tabletColSpanClass: 'md:col-span-3',
    singleMaxWidthClass: 'max-w-[540px]',
    defaultRowSpan: 28,
    placeholderMinHeightClass: 'min-h-[168px]'
  },
  wide: {
    desktopColSpanClass: 'lg:col-span-6',
    tabletColSpanClass: 'md:col-span-6',
    singleMaxWidthClass: 'max-w-[740px]',
    defaultRowSpan: 34,
    placeholderMinHeightClass: 'min-h-[176px]'
  }
}

function createProfile(
  key: NewTabDockModuleSettingKey,
  sizeTier: NewTabWidgetSizeTier
): NewTabWidgetLayoutProfile {
  const defaultSize = DEFAULT_NEW_TAB_MODULE_SIZE[key]
  const sizeLayout = NEW_TAB_WIDGET_SIZE_LAYOUTS[defaultSize]
  return {
    key,
    label: NEW_TAB_MODULE_SETTING_LABELS[key],
    sizeTier,
    defaultZone: DEFAULT_NEW_TAB_MODULE_PLACEMENT[key],
    defaultSize,
    ...SIZE_TIER_CONFIG[sizeTier],
    desktopColSpanClass: sizeLayout.desktopColSpanClass,
    tabletColSpanClass: sizeLayout.tabletColSpanClass,
    singleMaxWidthClass: sizeLayout.singleMaxWidthClass
  }
}

export const NEWTAB_WIDGET_LAYOUT_PROFILES: Record<
  NewTabDockModuleSettingKey,
  NewTabWidgetLayoutProfile
> = {
  spaces: createProfile('spaces', 'wide'),
  digest: createProfile('digest', 'wide'),
  rss: createProfile('rss', 'wide'),
  notes: createProfile('notes', 'standard'),
  focus: createProfile('focus', 'standard'),
  reminders: createProfile('reminders', 'standard'),
  weather: createProfile('weather', 'compact'),
  worldClock: createProfile('worldClock', 'compact'),
  countdown: createProfile('countdown', 'compact'),
  calculator: createProfile('calculator', 'compact'),
  quote: createProfile('quote', 'compact')
}

export function getNewTabWidgetLayoutProfile(
  key: NewTabDockModuleSettingKey
): NewTabWidgetLayoutProfile {
  return NEWTAB_WIDGET_LAYOUT_PROFILES[key]
}

export const NewtabWidgetZoneContext = createContext<NewTabWidgetZone>('below')

export function useNewtabWidgetZone(): NewTabWidgetZone {
  return useContext(NewtabWidgetZoneContext)
}

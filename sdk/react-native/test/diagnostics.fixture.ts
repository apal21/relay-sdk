import type { FeedbackReport } from '../src/types';

/** Representative native opening snapshot; no JavaScript device collector is involved. */
export function nativeDiagnostics(platform: 'ios' | 'android' = 'ios'): FeedbackReport['device'] {
  const common: FeedbackReport['device'] = {
    viewport: { width: 393, height: 852, scale: 3, orientation: 'portrait' },
    language: 'en-US', memoryTotalBytes: 8 * 1024 ** 3, processorCount: 6,
    lowPowerMode: false, appearance: 'dark', layoutDirection: 'ltr',
    displayWidthPixels: 1179, displayHeightPixels: 2556,
    safeAreaInsets: { top: 59, right: 0, bottom: 34, left: 0 }, networkType: 'wifi',
  };
  return platform === 'ios' ? {
    ...common, osName: 'iOS', osVersion: '26.0', model: 'iPhone', manufacturer: 'Apple',
    memoryAvailableAppBytes: 1024 ** 3, thermalState: 'nominal', locale: 'en_US',
    contentSizeCategory: 'UICTContentSizeCategoryL', displayMaxFramesPerSecond: 120,
    networkExpensive: false, networkConstrained: false,
    networkSupportsIPv4: true, networkSupportsIPv6: true, networkSupportsDNS: true,
  } : {
    ...common, osName: 'Android', osVersion: '16', osApiLevel: 36, model: 'Pixel', manufacturer: 'Google',
    memoryAvailableSystemBytes: 2 * 1024 ** 3, memoryLow: false, thermalState: 'none',
    fontScale: 1.3, displayRefreshRateHz: 120, isInMultiWindowMode: true,
    isInPictureInPictureMode: false, networkMetered: false, networkValidated: true, dataSaverEnabled: false,
  };
}

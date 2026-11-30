import React from 'react';
import { Image } from 'react-native';

export default function ScreenshotPreview({ uri }: { uri: string }) {
  return <Image testID="test.screenshotImage" accessibilityLabel="Captured app screen" source={{ uri }} resizeMode="contain" style={{ width: '100%', height: 220 }} />;
}

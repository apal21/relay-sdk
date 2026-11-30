import React from 'react';

export default function ScreenshotPreview({ uri }: { uri: string }) {
  return <img data-testid="test.screenshotImage" src={uri} alt="Captured app screen" style={{ width: '100%', maxHeight: 300, objectFit: 'contain' }} />;
}

import React, { useEffect, useRef } from 'react';
import type { LocalReplayPreview } from './local-media';

export default function VideoPreview({ clip }: { clip: LocalReplayPreview }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const element = video.current;
    if (element && clip.uri) { element.src = clip.uri; element.load(); }
    const stop = async () => { try { if (element) { element.pause(); element.removeAttribute('src'); element.load(); } } catch {} };
    clip.stop = stop;
    return () => { void stop(); };
  }, [clip]);
  return <video ref={video} data-testid="test.previewVideo" controls playsInline style={{ width: '100%', maxHeight: 300 }} />;
}

import { useEffect, useRef } from 'react';

export interface BlobImageProps {
  blob: Blob;
  alt: string;
  className?: string;
  testId?: string;
  onDecoded?: (dims: { width: number; height: number }) => void;
}

/** Renders an image Blob via a managed object URL and revokes it cleanly on change or unmount. */
export function BlobImage({ blob, alt, className, testId, onDecoded }: BlobImageProps) {
  const imgRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    const img = imgRef.current;
    if (!img || typeof URL.createObjectURL !== 'function') return;
    const url = URL.createObjectURL(blob);
    img.src = url;
    return () => {
      img.removeAttribute('src');
      URL.revokeObjectURL(url);
    };
  }, [blob]);

  return (
    <img
      ref={imgRef}
      className={className}
      alt={alt}
      decoding="async"
      data-testid={testId}
      data-bytes={blob.size}
      onLoad={(event) => {
        const element = event.currentTarget;
        if (element.naturalWidth > 0 && element.naturalHeight > 0) {
          element.dataset.loaded = 'true';
          element.dataset.naturalWidth = String(element.naturalWidth);
          element.dataset.naturalHeight = String(element.naturalHeight);
          onDecoded?.({ width: element.naturalWidth, height: element.naturalHeight });
        }
      }}
    />
  );
}

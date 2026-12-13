import { useEffect, useRef } from 'react';
import type { RgbaImage } from '../../shared/image/rgba';

interface RgbaCanvasProps {
  image: RgbaImage;
  label: string;
  testId?: string;
  className?: string;
}

/** Paints straight RGBA pixels at native size; CSS decides how large it is shown. */
export function RgbaCanvas({ image, label, testId, className }: RgbaCanvasProps) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const context = ref.current?.getContext('2d');
    if (!context) return;
    context.putImageData(new ImageData(image.data as Uint8ClampedArray<ArrayBuffer>, image.width, image.height), 0, 0);
  }, [image]);

  return <canvas ref={ref} className={className} width={image.width} height={image.height} role="img" aria-label={label} data-testid={testId} />;
}

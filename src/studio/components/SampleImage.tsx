import { sampleUrl, type SampleAsset } from '../samples/manifest';
import { useSamples } from '../samples/samplesStore';

/** A sample image on the transparency checker; reports whether the local file really decoded. */
export function SampleImage({ asset, testId, className }: { asset: SampleAsset; testId?: string; className?: string }) {
  const reportImage = useSamples((state) => state.reportImage);
  return (
    <img
      className={className}
      src={sampleUrl(asset.file)}
      alt={asset.name}
      width={asset.width}
      height={asset.height}
      decoding="async"
      data-testid={testId}
      onLoad={(event) => reportImage(asset.id, event.currentTarget.naturalWidth > 0)}
      onError={() => reportImage(asset.id, false)}
    />
  );
}

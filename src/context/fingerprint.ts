import {
  hashComponents,
  loadSources,
  prepareForSources,
  sources
} from '@fingerprintjs/fingerprintjs';
import type { Source, UnknownSources } from '@fingerprintjs/fingerprintjs';

type SourceOptions = Parameters<typeof sources.webGlBasics>[0] & { debug: boolean };

export function guardSource(
  source: Source<SourceOptions, unknown>,
  canCollect: () => Promise<boolean>,
  isCurrent: () => boolean
): Source<SourceOptions, unknown> {
  return async (options) => {
    if (!(await canCollect()) || !isCurrent()) return undefined;
    const result = await source(options);
    if (typeof result !== 'function') return result;
    return async () => ((await canCollect()) && isCurrent() ? result() : undefined);
  };
}

export async function collectFingerprint(
  canCollect: () => Promise<boolean>,
  isCurrent: () => boolean
): Promise<string | null> {
  // load() starts sources before resolving. Own its idle boundary instead (FingerprintJS is pinned).
  await prepareForSources();
  if (!(await canCollect())) return null;
  const guarded: UnknownSources<SourceOptions> = Object.fromEntries(
    Object.entries(sources).map(([key, source]) => [
      key,
      guardSource(source, canCollect, isCurrent)
    ])
  );
  const getComponents = loadSources(guarded, { cache: {}, debug: false }, []);
  const components = await getComponents();
  return (await canCollect()) && isCurrent() ? hashComponents(components) : null;
}

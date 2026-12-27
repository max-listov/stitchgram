import type { ProductBuild } from 'stitchkit/products';

/** The compiler writes this into a program. Code that runs from a checkout does not have it. */
declare const STITCHGRAM_BUILD: ProductBuild | undefined;

/** What this program was built from. */
export const ownBuild: ProductBuild =
  typeof STITCHGRAM_BUILD === 'undefined' ? { kind: 'development' } : STITCHGRAM_BUILD;

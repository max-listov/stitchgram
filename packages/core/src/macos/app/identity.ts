/** The optional menu bar app. It shares no bundle, process or launchd job with the service. */
export const APP = {
  name: 'StitchGram',
  bundleId: 'com.stitchgram.app',
  executable: 'StitchGram',
  archive: 'StitchGram.app.zip',
  minimumSystem: '14.0',
} as const;

declare module '@jitsi/rnnoise-wasm/dist/rnnoise.js' {
  const create: (options: { locateFile(name: string): string }) => Promise<unknown>;
  export default create;
}

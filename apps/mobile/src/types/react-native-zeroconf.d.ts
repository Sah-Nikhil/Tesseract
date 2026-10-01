// react-native-zeroconf ships no TypeScript types (checked node_modules — "main":
// "dist", no "types" field, no .d.ts files). Minimal ambient declaration covering
// only what v0.11 D5's rediscovery flow uses; see the package's README "Quick
// Start" and API Reference sections for the full (untyped) surface.
declare module 'react-native-zeroconf' {
  export interface ZeroconfService {
    name: string;
    host: string;
    port: number;
    addresses: string[];
    txt: Record<string, string>;
    fullName: string;
  }

  export default class Zeroconf {
    on(event: 'start' | 'stop' | 'error' | 'found' | 'resolved' | 'remove' | 'update', cb: (arg?: unknown) => void): void;
    on(event: 'resolved', cb: (service: ZeroconfService) => void): void;
    removeListener(event: 'resolved', cb: (service: ZeroconfService) => void): void;
    removeAllListeners(event?: string): void;
    scan(type?: string, protocol?: string, domain?: string): void;
    stop(): void;
    getServices(): Record<string, ZeroconfService>;
  }
}

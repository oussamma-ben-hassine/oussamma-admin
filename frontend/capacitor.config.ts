import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'tn.oussamma.admin',
  appName: 'Oussamma Admin',
  webDir: 'dist',
  android: {
    allowMixedContent: true,
    backgroundColor: '#0b1120',
  },
};

export default config;

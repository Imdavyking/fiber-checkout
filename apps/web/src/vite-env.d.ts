/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_DEMO_MERCHANT_ID?: string;
  readonly VITE_DEMO_UDT_AMOUNT?: string;
  readonly VITE_STRIPE_PUBLISHABLE_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

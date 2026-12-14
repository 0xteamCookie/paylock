declare module '*.css';
declare module '*?raw' {
  const text: string;
  export default text;
}
interface ImportMetaEnv { readonly DEV: boolean; readonly PROD: boolean; readonly MODE: string }
interface ImportMeta { readonly env: ImportMetaEnv }

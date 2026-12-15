declare module '*.css';
declare module '*?raw' {
  const text: string;
  export default text;
}
declare module '*?url' {
  const url: string;
  export default url;
}
interface ImportMetaEnv { readonly DEV: boolean; readonly PROD: boolean; readonly MODE: string }
interface ImportMeta { readonly env: ImportMetaEnv }

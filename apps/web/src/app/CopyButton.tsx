import { Button, toast } from '../components';

/** Copies a value to the clipboard and says so in a toast. */
export function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
  const copy = () => {
    navigator.clipboard.writeText(value).then(
      () => toast.success('Copied'),
      () => toast.error('Could not copy. Select the text and copy it by hand.'),
    );
  };
  return <Button size="sm" onClick={copy} aria-label={label}>Copy</Button>;
}

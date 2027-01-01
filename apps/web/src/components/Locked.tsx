import { useEffect, useState } from 'react';
import { setToken } from '../lib/api';
import { queryClient } from '../lib/hooks';
import { Button, Field, Input, Modal } from './ui';

/** Only when T-Cap was started with a token of its own (T_CAP_TOKEN): then the page has to know it too. */
export function Locked() {
  const [open, setOpen] = useState(false);
  const [token, setText] = useState('');
  useEffect(() => {
    const ask = () => setOpen(true);
    window.addEventListener('tcap:unauthorized', ask);
    return () => window.removeEventListener('tcap:unauthorized', ask);
  }, []);
  return (
    <Modal open={open} onClose={() => {}} title="This T-Cap has a token">
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          setToken(token.trim());
          setText('');
          setOpen(false);
          void queryClient.resetQueries();
        }}
      >
        <Field label="Token" hint="It is what T_CAP_TOKEN says where T-Cap was started.">
          <Input type="password" autoFocus autoComplete="off" value={token} onChange={(e) => setText(e.target.value)} data-testid="token" />
        </Field>
        <Button type="submit" variant="primary" disabled={!token.trim()}>
          Open T-Cap
        </Button>
      </form>
    </Modal>
  );
}

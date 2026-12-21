import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: {} }));
const { autostartEntry } = await import('./login');

describe('autostartEntry', () => {
  it('starts Yana hidden', () => {
    expect(autostartEntry('/opt/Yana/yana')).toBe(
      '[Desktop Entry]\nType=Application\nName=Yana\nExec="/opt/Yana/yana" --hidden\nX-GNOME-Autostart-enabled=true\n',
    );
  });
  it('keeps a path with spaces and quotes whole', () => {
    expect(autostartEntry('/home/a b/Yana "x"/yana$1')).toContain(
      'Exec="/home/a b/Yana \\\\"x\\\\"/yana\\\\$1" --hidden',
    );
    expect(autostartEntry('/opt/100%/yana')).toContain('Exec="/opt/100%%/yana" --hidden');
  });
});

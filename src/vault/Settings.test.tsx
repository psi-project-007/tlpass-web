// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsScreen } from './Settings';

// TPASS-167: the auto-lock control in Settings → Security.

afterEach(cleanup);

function renderSettings(onSave = vi.fn().mockResolvedValue(undefined), onNewRecoveryKey = vi.fn()) {
  render(
    <SettingsScreen
      email="a@example.com"
      settings={{ autoLockMinutes: 5, lockOnSleep: true }}
      onSave={onSave}
      onChangeMasterPassword={vi.fn()}
      onNewRecoveryKey={onNewRecoveryKey}
      onBack={vi.fn()}
      onLock={vi.fn()}
      onLogout={vi.fn()}
    />,
  );
  return onSave;
}

describe('SettingsScreen', () => {
  it('offers a new recovery key (TLP-040)', () => {
    const onNew = vi.fn();
    renderSettings(undefined, onNew);
    fireEvent.click(screen.getByRole('button', { name: 'Create a new recovery key' }));
    expect(onNew).toHaveBeenCalledOnce();
  });

  it('shows lock on sleep on and saves it off, keeping the period (TLP-017 AC4)', async () => {
    const onSave = renderSettings();
    const box = screen.getByRole('checkbox', { name: 'Lock when my device sleeps' }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    expect(onSave).toHaveBeenCalledWith({ autoLockMinutes: 5, lockOnSleep: false });
    expect((await screen.findByRole('status')).textContent).toContain('Saved.');
  });

  it('offers 1, 5, 15, 30 and 60 minutes with the current value selected', () => {
    renderSettings();
    const select = screen.getByRole('combobox', { name: /Lock after inactivity/ }) as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(['1', '5', '15', '30', '60']);
    expect(select.value).toBe('5');
  });

  it('saves a new period at once and keeps the other settings', async () => {
    const onSave = renderSettings();
    fireEvent.change(screen.getByRole('combobox', { name: /Lock after inactivity/ }), { target: { value: '15' } });
    expect(onSave).toHaveBeenCalledWith({ autoLockMinutes: 15, lockOnSleep: true });
    expect((await screen.findByRole('status')).textContent).toContain('Saved.');
  });

  it('shows an error when saving fails', async () => {
    renderSettings(vi.fn().mockRejectedValue(new Error('offline')));
    fireEvent.change(screen.getByRole('combobox', { name: /Lock after inactivity/ }), { target: { value: '1' } });
    expect((await screen.findByRole('status')).textContent).toContain('Could not save.');
  });
});

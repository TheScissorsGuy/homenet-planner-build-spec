import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Archive, ClipboardCheck, Copy, MoreHorizontal, MoveRight, Pencil, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import type { Device } from '@homenet/shared';
import { useApp } from '@/lib/app-state';
import { Button } from '@/components/ui/button';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import {
  CloneDeviceDialog,
  DecommissionDialog,
  DeleteDeviceDialog,
  EditDeviceDialog,
  MoveDeviceDialog,
} from './DeviceDialogs';

type Which = 'edit' | 'clone' | 'move' | 'decommission' | 'delete' | null;

/** Device action menu, used on table rows and the device page. Hidden for viewers. */
export function DeviceActions({
  device,
  variant = 'menu',
}: {
  device: Device;
  variant?: 'menu' | 'buttons';
}) {
  const app = useApp();
  const [open, setOpen] = useState<Which>(null);
  const navigate = useNavigate();
  if (!app.can('editor')) return null;
  const checklist = () =>
    void api
      .post(`/devices/${device.id}/onboarding/start`)
      .then(() => navigate({ to: '/inventory/new-devices', search: { device: device.id } as never }));
  const dialogs = (
    <>
      <EditDeviceDialog
        device={device}
        open={open === 'edit'}
        onOpenChange={(v) => setOpen(v ? 'edit' : null)}
      />
      <CloneDeviceDialog
        device={device}
        open={open === 'clone'}
        onOpenChange={(v) => setOpen(v ? 'clone' : null)}
      />
      <MoveDeviceDialog
        device={device}
        open={open === 'move'}
        onOpenChange={(v) => setOpen(v ? 'move' : null)}
      />
      <DecommissionDialog
        device={device}
        open={open === 'decommission'}
        onOpenChange={(v) => setOpen(v ? 'decommission' : null)}
      />
      <DeleteDeviceDialog
        device={device}
        open={open === 'delete'}
        onOpenChange={(v) => setOpen(v ? 'delete' : null)}
      />
    </>
  );
  const items = (
    <>
      <MenuItem onSelect={() => setOpen('edit')}>
        <Pencil /> Edit
      </MenuItem>
      <MenuItem onSelect={() => setOpen('move')}>
        <MoveRight /> Move…
      </MenuItem>
      <MenuItem onSelect={() => setOpen('clone')}>
        <Copy /> Clone…
      </MenuItem>
      <MenuItem onSelect={checklist}>
        <ClipboardCheck /> New-device checklist
      </MenuItem>
      <MenuSeparator />
      <MenuItem onSelect={() => setOpen('decommission')} disabled={device.status === 'retired'}>
        <Archive /> Decommission…
      </MenuItem>
      <MenuItem onSelect={() => setOpen('delete')} className="text-danger">
        <Trash2 /> Delete…
      </MenuItem>
    </>
  );
  if (variant === 'buttons') {
    return (
      <>
        <Button variant="secondary" size="sm" onClick={() => setOpen('edit')}>
          <Pencil /> Edit
        </Button>
        <Button variant="secondary" size="sm" onClick={() => setOpen('move')}>
          <MoveRight /> Move
        </Button>
        <Menu>
          <MenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="More actions">
              <MoreHorizontal />
            </Button>
          </MenuTrigger>
          <MenuContent>{items}</MenuContent>
        </Menu>
        {dialogs}
      </>
    );
  }
  return (
    <>
      <Menu>
        <MenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${device.name}`}>
            <MoreHorizontal />
          </Button>
        </MenuTrigger>
        <MenuContent>{items}</MenuContent>
      </Menu>
      {dialogs}
    </>
  );
}

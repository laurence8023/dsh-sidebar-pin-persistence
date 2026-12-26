/*
 * Temporary workaround for DSH 0.3.0-rc.5.
 *
 * The browser half attaches one observer to the sidebar's existing in-memory
 * pin store. It does not render UI, replace a slot occupant, or change the
 * official pin controls. Storage is local to this browser origin.
 */
window.__ModuleLoader__.load({
  id: 'dsh-sidebar-pin-persistence',
  factory() {
    const STORAGE_KEY = 'dsh-sidebar-pin-persistence:unpinned';
    const OWNER = '@deepseek-ai/dsh-client-ui-sidebar';

    // A valid value is a list of unique, nonempty panel ids. Plugins is never
    // manually unpinned, so its presence means this is not our saved shape.
    function readIds(value) {
      if (!Array.isArray(value) || !value.every(id => typeof id === 'string' && id.length > 0 && id !== 'plugins')) {
        return undefined;
      }
      return Array.from(new Set(value));
    }

    function attach(slots, storage, report) {
      function readSaved() {
        try {
          const text = storage.getItem(STORAGE_KEY);
          if (text === null) return [];
          const ids = readIds(JSON.parse(text));
          if (ids !== undefined) return ids;
          report('ignored a malformed saved pin list; using defaults for this launch');
        } catch (error) {
          report('could not read saved pin choices; using defaults for this launch', error);
        }
        return [];
      }

      function save(record) {
        if (!record.active || binding !== record) return;
        let ids;
        try {
          ids = readIds(record.unpinned.getSnapshot());
        } catch (error) {
          report('could not read the sidebar pin state; not saving', error);
          return;
        }
        if (ids === undefined) {
          report('sidebar returned an unexpected pin state; not saving');
          return;
        }
        const next = JSON.stringify(ids);
        if (next === record.last) return;
        try {
          storage.setItem(STORAGE_KEY, next);
          record.last = next;
        } catch (error) {
          report('could not save sidebar pin choices', error);
        }
      }

      let binding;
      let warnedEntry;

      function unbind(expected) {
        if (binding === undefined || (expected !== undefined && binding !== expected)) return;
        const old = binding;
        binding = undefined;
        old.active = false;
        old.unsubscribe();
      }

      function candidates() {
        // These are the ordinary child slots on ui-sidebar's root registration.
        // sidebar.panellist belongs to the nested sidebar.panel.icon factory;
        // it is NOT a child of the sidebar entry itself.
        return slots.entriesOfSlot('sidebar').filter(entry =>
          entry.module === OWNER
          && entry.options?.id === undefined
          && entry.options?.key === undefined
          && (entry.options?.priority ?? 0) === 0
          && entry.children?.['sidebar.brand.mark']?.kind === 'single'
          && entry.children?.['sidebar.workspaces']?.kind === 'single'
          && entry.children?.['sidebar.workspaces']?.scope === 'root'
          && entry.children?.['sidebar.settings']?.kind === 'single'
          && entry.children?.['sidebar.settings']?.scope === 'root'
          && entry.children?.['sidebar.panellist.actions']?.kind === 'list'
          && entry.children?.['sidebar.panellist.actions']?.scope === 'root',
        );
      }

      function bind(entry) {
        let face;
        try {
          face = entry.inject?.();
        } catch (error) {
          face = undefined;
        }
        const unpinned = face?.hooks?.entryPins;
        const compatible = typeof face?.setPinned === 'function'
          && unpinned !== null && typeof unpinned === 'object'
          && typeof unpinned.getSnapshot === 'function'
          && typeof unpinned.subscribe === 'function';
        if (!compatible) {
          if (warnedEntry !== entry) {
            warnedEntry = entry;
            report('installed sidebar interface differs from the verified version; leaving pin state unchanged');
          }
          return;
        }

        try {
          for (const id of readSaved()) face.setPinned(id, false);
          const initial = readIds(unpinned.getSnapshot());
          if (initial === undefined) throw new Error('unexpected initial pin state');
          const record = { entry, unpinned, active: true, last: JSON.stringify(initial), unsubscribe() {} };
          const unsubscribe = unpinned.subscribe(() => save(record));
          if (typeof unsubscribe !== 'function') throw new Error('pin state subscription returned no disposer');
          record.unsubscribe = unsubscribe;
          binding = record;
          warnedEntry = undefined;
        } catch (error) {
          unbind();
          if (warnedEntry !== entry) {
            warnedEntry = entry;
            report('could not initialize pin persistence; leaving the official in-memory behavior unchanged', error);
          }
        }
      }

      function reconcile() {
        if (binding !== undefined && !slots.entriesOfSlot('sidebar').includes(binding.entry)) unbind(binding);
        if (binding !== undefined) return;
        const [entry] = candidates();
        if (entry !== undefined) bind(entry);
      }

      const offSlotChanges = slots.subscribe('sidebar', reconcile);
      const offEntryErrors = slots.onEntryError(key => { if (key === 'sidebar') reconcile(); });
      try {
        reconcile();
      } catch (error) {
        unbind();
        report('could not observe sidebar pin changes; leaving the official in-memory behavior unchanged', error);
      }

      return {
        dispose() {
          unbind();
          offEntryErrors();
          offSlotChanges();
        },
      };
    }

    function report(message, error) {
      if (error === undefined) console.warn('[dsh-sidebar-pin-persistence] ' + message);
      else console.warn('[dsh-sidebar-pin-persistence] ' + message, error);
    }

    function apply(ctx) {
      let storage;
      try {
        storage = globalThis.localStorage;
      } catch (error) {
        report('localStorage is unavailable; pin choices will remain in memory', error);
        return;
      }
      if (storage === undefined || storage === null) {
        report('localStorage is unavailable; pin choices will remain in memory');
        return;
      }
      // Declaration-aware: if the sidebar is recreated, the old observer is
      // disposed and a fresh one attaches to the new sidebar instance.
      ctx.slots.inject('sidebar', () => {
        const observer = attach(ctx.slots, storage, report);
        return () => observer.dispose();
      });
    }

    return { inject: ['slots'], apply };
  },
});

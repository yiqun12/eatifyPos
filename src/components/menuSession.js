import { runTransaction } from 'firebase/firestore';
import { db } from '../firebase';

export function isMenuRow(item) {
  return item.name !== 'Enter Meal Name' || item.CHI !== '填写菜品名称';
}

export function readMenu(snapshot) {
  if (!snapshot.exists()) throw new Error('Menu not found.');
  const { key, ...metadata } = snapshot.data();
  const items = JSON.parse(key);
  if (!Array.isArray(items) || items.some(item => !item || typeof item !== 'object')) {
    throw new Error('Invalid menu.');
  }
  return { items, key, metadata };
}

// Storage is a mirror. Another tab or a full disk must never change what this editor submits.
function mirror(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch (error) {
    console.warn('Could not cache menu locally', error);
  }
}

export function openMenu(ref, snapshot) {
  if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) {
    throw new Error('Waiting for server confirmation.');
  }
  const { items, key, metadata } = readMenu(snapshot);
  const options = JSON.parse(metadata.globalModification || '[]');
  if (!Array.isArray(options)) throw new Error('Invalid menu options.');

  let saved = key;
  let draft = key;
  let saving = false;
  let closed = false;
  const store = ref.id;
  mirror('TitleLogoNameContent', JSON.stringify(metadata));
  mirror('Old_' + store, key);
  mirror(store, key);

  return {
    items,
    options,
    close() { closed = true; },
    get dirty() { return draft !== saved; },
    edit(next) {
      // A scanner or translation can finish after navigation.
      if (closed) return;
      this.items = next;
      draft = JSON.stringify(next);
      mirror(store, draft);
    },
    discard() {
      try {
        if (localStorage.getItem(store) === draft) mirror(store, saved);
      } catch (error) {
        console.warn('Could not read local menu', error);
      }
      draft = saved;
    },
    async save() {
      if (saving) throw new Error('A save is already in progress.');
      if (draft === saved) return;
      const submitted = draft;
      saving = true;
      try {
        await runTransaction(db, async transaction => {
          const current = await transaction.get(ref);
          if (!current.exists() || current.data().key !== saved) {
            throw new Error('The menu has changed. Review the latest menu before saving.');
          }
          transaction.update(ref, { key: submitted });
        });
        saved = submitted;
        mirror('Old_' + store, saved);
      } finally {
        saving = false;
      }
    }
  };
}

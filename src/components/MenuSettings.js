import React, { useEffect, useState } from 'react';
import { doc, getDocFromCache, getDocFromServer } from 'firebase/firestore';
import { useUserContext } from '../context/userContext';
import { db } from '../firebase';
import Food from './admin_food';
import { openMenu, readMenu } from './menuSession';

export default function MenuSettings({ store, onLeave }) {
  const { user } = useUserContext();
  const [attempt, setAttempt] = useState(0);
  if (!user?.uid || !store) return null;
  return <MenuLoad key={JSON.stringify([user.uid, store, attempt])}
    uid={user.uid} store={store} onLeave={onLeave}
    retry={() => setAttempt(n => n + 1)} />;
}

function MenuLoad({ uid, store, onLeave, retry }) {
  const [preview, setPreview] = useState(null);
  const [session, setSession] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const ref = doc(db, 'stripe_customers', uid, 'TitleLogoNameContent', store);
    let active = true;
    let editor;
    getDocFromCache(ref).then(snapshot => {
      if (active && !editor) setPreview(readMenu(snapshot).items.filter(
        item => item.name !== 'Enter Meal Name' && item.CHI !== '填写菜品名称'
      ));
    }).catch(() => {}); // Cache misses are expected on new devices.

    getDocFromServer(ref).then(snapshot => {
      if (!active) return;
      if (!snapshot.exists()) {
        active = false;
        setPreview(null);
        setFailed(true);
        return;
      }
      editor = openMenu(ref, snapshot);
      setSession(editor);
      setPreview(null);
    }).catch(error => {
      if (!active) return;
      if (error.code === 'permission-denied' || error.code === 'unauthenticated') {
        setPreview(null);
        active = false;
      }
      setFailed(true);
    });
    return () => {
      active = false;
      editor?.close();
      if (editor?.dirty) onLeave(editor);
    };
  }, [uid, store, onLeave]);

  if (session) {
    const refresh = () => {
      if (session.dirty && !window.confirm('Discard unsaved changes and reload the menu?')) return;
      session.discard();
      retry();
    };
    return <Food store={store} session={session} refresh={refresh} />;
  }

  // Do not mount editable rows (or their write effects) from a possibly stale snapshot.
  return <section className="mt-3">
    <div role="status">
      {preview && 'Cached menu · Read only. '}
      {failed ? 'Cannot verify the menu. Check your connection.' : 'Loading latest menu…'}
      {failed && <button className="btn btn-neutral btn-sm" onClick={retry}>Retry</button>}
    </div>
    {preview && <table className="table">
      <thead><tr><th>Item</th><th>Category</th><th>Price</th></tr></thead>
      <tbody>{preview.map(item => <tr key={item.id}>
        <td>{item.name} {item.CHI}</td><td>{item.category}</td><td>{item.subtotal}</td>
      </tr>)}</tbody>
    </table>}
  </section>;
}

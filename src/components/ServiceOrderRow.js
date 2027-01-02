import React from 'react';
import { readCart } from '../cartRevision';
import { orderLabel, currentOrder } from '../serviceOrders';
import { parseDateUTC } from '../comonFunctions';

function Lines({ data, canceled }) {
  let items;
  try { items = Array.isArray(data) ? data : JSON.parse(data || '[]'); }
  catch { return <div>Receipt unavailable</div>; }
  if (!Array.isArray(items)) return <div>Receipt unavailable</div>;
  return items.map((item, i) => {
    const options = Object.values(item.attributeSelected || {}).flat().map(x =>
      typeof x === 'string' ? x : x?.type || x?.name).filter(Boolean);
    const line = [item.name || item.CHI, options.join(', '), '× ' + item.quantity,
      Number.isFinite(+item.itemTotalPrice) ? '$' + Number(item.itemTotalPrice).toFixed(2) : ''].filter(Boolean).join(' · ');
    return <div className="receipt-item" key={i}>{canceled ? <del>{line}</del> : line}</div>;
  });
}

export default function ServiceOrderRow({ row, zone, store, mobile, expanded, toggle, print, tips }) {
  const { ticket, payments, voids, merged } = row;
  const label = orderLabel(ticket, true) || '…';
  const key = store + '-' + row.tableNum;
  const showCart = expanded && ticket.state === 'Open' && currentOrder(key)?.id === ticket.id;
  const total = payments.reduce((sum, part) => sum + part.total, 0);
  const status = ticket.state === 'Open' ? (payments.length ? 'Part paid' : 'Open') :
    payments.length > 1 ? 'Split (' + payments.length + ')' : payments[0]?.status || ticket.state || '—';
  const actions = part => <span onClick={event => event.stopPropagation()}>
    <button className="btn btn-sm btn-success mr-1" onClick={() => tips(part)}>Add Cash Tips</button>
    <button className="btn btn-sm btn-warning mr-1" onClick={() => print(part)}>Print Receipt</button>
  </span>;
  const gratuity = Number(payments[0]?.metadata?.service_fee) || Number(payments[0]?.metadata?.tips);
  const subtotal = Number(payments[0]?.metadata?.subtotal);
  return <>
    <tr className="order" onClick={toggle}>
      {!mobile && <td className="notranslate">{label}</td>}
      {!mobile && <td className="order-number notranslate">{(payments[0]?.id || ticket.id).slice(0, 4)}</td>}
      <td className="order-name notranslate">{mobile && label + ' · '}{row.tableNum || 'Takeout'}</td>
      <td className="order-status">{status}
        {payments.some(p => p.additionalCards?.length) &&
          <div className="text-danger font-weight-bold">Extra card payment · Check details</div>}
        {voids.length > 0 && <div className="text-danger">Canceled × {voids.length}</div>}
      </td>
      <td className="order-total notranslate">{payments.length ? '$' + total.toFixed(2) : '—'}
        {payments.length === 1 && subtotal > 0 && Number.isFinite(gratuity) &&
          <small> ({(gratuity / subtotal * 100).toFixed(2)}% Gratuity)</small>}
      </td>
      <td className="order-date notranslate"><time dateTime={row.date}>{row.date}</time>
        {ticket.closedAt && <div>Closed {parseDateUTC(ticket.closedAt, zone)}</div>}
      </td>
      {!mobile && <td className="order-details">
        {payments.length === 1 && actions(payments[0])}
        <button className="btn btn-sm btn-outline-dark" aria-expanded={expanded}>
        {expanded ? 'Close Details' : 'View Details'}</button></td>}
    </tr>
    {expanded && <tr><td colSpan={mobile ? 4 : 7} style={{ background: '#f8f9fa', padding: 12 }}>
      {showCart && <Lines data={readCart(key)} />}
      {merged.map(o => <div key={o.id}>Merged {orderLabel(o)} · {o.tableNum}</div>)}
      {payments.map(part => <div className="receipt" key={part.id}>
        <strong>{part.status} · {part.date} · ${part.total.toFixed(2)}</strong>
        <div>Order ID: {part.id}</div>
        {part.additionalCards?.map(card => <div key={card.id} className="alert alert-warning">
          Also paid by card · ${Number(card.metadata.total).toFixed(2)} · {parseDateUTC(card.dateTime, zone)}
          <div>Payment ID: {card.intent_ID}</div>
          Counted once in sales. Check the reader and cash drawer. No automatic refund.
        </div>)}
        <Lines data={part.receiptData} />
        <div>{['subtotal','discount','service_fee','tax','tips','total'].map(key =>
          <span key={key} className="mr-2">{key} ${Number(part.metadata?.[key] || 0).toFixed(2)}</span>)}</div>
        {(mobile || payments.length > 1) && actions(part)}
      </div>)}
      {voids.map(part => <div key={part.id} className="text-danger">
        Canceled · {part.date} · {part.tableNum}
        <Lines data={part.receiptData} canceled />
      </div>)}
    </td></tr>}
  </>;
}

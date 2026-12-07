import { translate as t, useLanguage } from '../localization/language';
import { useBazaar } from '../hooks/useBazaar';
import { money } from '../utils/formatCurrency';
import { dateTime } from '../utils/formatDate';
import { labelFor, orderNumber } from '../utils/calculations';
import { BundleBreakdown } from './BundlePrices';

export default function Receipt({ sale, payment, extraClass = '' }) {
  useLanguage();
  const { events, settings } = useBazaar();
  const bazaar = events.find((event) => event.id === sale.event_id);
  return <section className={'receipt print-area ' + extraClass} aria-label={payment ? t("Payment receipt") : t("Order receipt")}>
    <header>{settings?.logo && <img src={settings.logo} alt="" />}<h2>{settings?.organization || 'KKC Food Bazaar'}</h2><p>{bazaar?.name}{bazaar?.location && ' · ' + bazaar.location}</p><strong>{payment ? t("Payment receipt") : t("Order receipt")} · {orderNumber(sale)}</strong></header>
    <div className="receipt-info"><span>{sale.customer_name}</span><span>{dateTime(payment?.paid_at || sale.created_at)}</span></div>
    {payment ? <dl className="receipt-totals"><div><dt>{payment.amount < 0 ? 'Refund' : t("Payment received")}</dt><dd>{money(Math.abs(payment.amount))}</dd></div><div><dt>{t("Method")}</dt><dd>{payment.method}</dd></div><div><dt>Reference</dt><dd>{payment.reference || payment.id}</dd></div></dl> : <>
      <table><thead><tr><th scope="col">Item</th><th scope="col">{t("Qty")}</th><th scope="col">{t("Amount")}</th></tr></thead><tbody>{sale.sale_items.map((item) => <tr key={item.id}><td>{item.product_name}<small>{item.serving_size}</small><BundleBreakdown pricing={item.pricing_snapshot} /></td><td>{item.quantity}</td><td>{money(item.subtotal)}</td></tr>)}</tbody></table>
      <dl className="receipt-totals"><div><dt>{t("Order total")}</dt><dd>{money(sale.total)}</dd></div><div><dt>{t("Paid")}</dt><dd>{money(sale.amount_paid)}</dd></div>{sale.status !== 'voided' && <div><dt>{t("Balance")}</dt><dd>{money(sale.balance)}</dd></div>}{Number(sale.change_due) > 0 && sale.status !== 'voided' && <div><dt>{t("Change at checkout")}</dt><dd>{money(sale.change_due)}</dd></div>}<div><dt>Status</dt><dd>{t(labelFor(sale.status))}</dd></div></dl>
    </>}
    <footer>{settings?.receipt_footer || t("Thank you for supporting KKC Food Bazaar!")}</footer>
  </section>;
}

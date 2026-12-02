export default function OrderProducts({ items = [] }) {
  return items.map((item,index) => (
    <span className="order-product-line" key={item.id}>
      {item.product_name} ×{item.quantity}{index < items.length - 1 && ', '}
    </span>
  ));
}

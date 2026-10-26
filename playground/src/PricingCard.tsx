interface Props {
  name: string;
  price: string;
  features: string[];
  featured?: boolean;
}

export function PricingCard({ name, price, features, featured }: Props) {
  return (
    <article className={featured ? 'card card-featured' : 'card'}>
      <h2 className="card-name">{name}</h2>
      <p className="card-price">
        {price}
        <span className="card-period">/mo</span>
      </p>
      <ul className="card-features">
        {features.map((f) => (
          <li key={f}>{f}</li>
        ))}
      </ul>
      <button className="card-cta">Choose {name}</button>
    </article>
  );
}

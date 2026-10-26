import { useState } from 'react';
import { PricingCard } from './PricingCard';

// Deliberately slightly-off UI to practise pinpointing on.
export function App() {
  const [open, setOpen] = useState(false);
  return (
    <main className="page">
      <header className="hero">
        <h1 className="hero-title">Plans for every team</h1>
        <p className="hero-sub">Start free. Upgrade when it clicks.</p>
        <div className="menu-wrap" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
          <button className="menu-trigger">Resources ▾</button>
          {open && (
            <ul className="menu">
              <li>Docs</li>
              <li>Changelog</li>
              <li>Status</li>
            </ul>
          )}
        </div>
      </header>
      <section className="pricing">
        <PricingCard name="Hobby" price="$0" features={['1 project', 'Community support']} />
        <PricingCard name="Pro" price="$24" features={['Unlimited projects', 'Email support', 'Analytics']} featured />
        <PricingCard name="Team" price="$79" features={['Everything in Pro', 'SSO']} />
      </section>
    </main>
  );
}

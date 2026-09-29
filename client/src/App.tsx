const connections = [
  { provider: "HubSpot", status: "Connected", lastRun: "128 contacts synced" },
  { provider: "Stripe", status: "Reauth required", lastRun: "429 retry scheduled" },
  { provider: "Salesforce", status: "Queued", lastRun: "Manual sync waiting" }
];

export default function App() {
  return (
    <main>
      <header>
        <h1>Integration Sync Hub</h1>
        <p>OAuth connections, webhook ingestion, retries, logs, conflicts.</p>
      </header>
      <section>
        {connections.map((connection) => (
          <article key={connection.provider}>
            <div>
              <strong>{connection.provider}</strong>
              <span>{connection.lastRun}</span>
            </div>
            <em>{connection.status}</em>
          </article>
        ))}
      </section>
    </main>
  );
}

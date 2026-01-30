import { createAgent } from '@lucid-agents/core';
import { http } from '@lucid-agents/http';
import { createAgentApp } from '@lucid-agents/hono';
import { payments, paymentsFromEnv } from '@lucid-agents/payments';
import { z } from 'zod';

const agent = await createAgent({
  name: 'defi-dashboard-agent',
  version: '1.0.0',
  description: 'Real-time DeFi analytics: chain TVL, protocol stats, yields, and token prices from DeFiLlama & CoinGecko',
})
  .use(http())
  .use(payments({ config: paymentsFromEnv() }))
  .build();

const { app, addEntrypoint } = await createAgentApp(agent);

// === HELPER: Fetch real data ===
async function fetchJSON(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`API error: ${response.status}`);
  return response.json();
}

// === FREE ENDPOINT: Overview of top chains ===
addEntrypoint({
  key: 'overview',
  description: 'Free overview of top 10 chains by TVL - try before you buy',
  input: z.object({}),
  price: { amount: 0 },
  handler: async () => {
    const chains = await fetchJSON('https://api.llama.fi/v2/chains');
    const sorted = chains
      .sort((a: any, b: any) => b.tvl - a.tvl)
      .slice(0, 10)
      .map((c: any) => ({
        name: c.name,
        tvl: c.tvl,
        tvlFormatted: `$${(c.tvl / 1e9).toFixed(2)}B`,
      }));
    return {
      output: {
        topChains: sorted,
        totalChains: chains.length,
        fetchedAt: new Date().toISOString(),
        dataSource: 'DeFiLlama API (live)',
      },
    };
  },
});

// === PAID ENDPOINT 1 ($0.001): Protocol lookup ===
addEntrypoint({
  key: 'protocol',
  description: 'Get detailed info for a specific DeFi protocol by slug (e.g., "aave", "lido", "uniswap")',
  input: z.object({ slug: z.string().describe('Protocol slug e.g. aave, lido, uniswap') }),
  price: { amount: 1000 },
  handler: async (ctx) => {
    const protocol = await fetchJSON(`https://api.llama.fi/protocol/${ctx.input.slug}`);
    // Get current TVL from chainTvls or calculate from latest tvl entry
    const currentTvl = protocol.currentChainTvls
      ? Object.values(protocol.currentChainTvls).reduce((sum: number, v: any) => sum + (typeof v === 'number' ? v : 0), 0)
      : (Array.isArray(protocol.tvl) ? protocol.tvl[protocol.tvl.length - 1]?.totalLiquidityUSD : protocol.tvl) || 0;
    return {
      output: {
        name: protocol.name,
        symbol: protocol.symbol,
        tvl: currentTvl,
        tvlFormatted: `$${(currentTvl / 1e9).toFixed(2)}B`,
        chains: protocol.chains,
        chainTvls: protocol.currentChainTvls,
        category: protocol.category,
        url: protocol.url,
        twitter: protocol.twitter,
        fetchedAt: new Date().toISOString(),
      },
    };
  },
});

// === PAID ENDPOINT 2 ($0.002): Top protocols by category ===
addEntrypoint({
  key: 'top-protocols',
  description: 'Get top protocols filtered by category (e.g., "Liquid Staking", "Lending", "DEX")',
  input: z.object({
    category: z.string().optional().describe('Filter by category: Liquid Staking, Lending, DEX, Bridge, etc.'),
    limit: z.number().optional().default(10),
  }),
  price: { amount: 2000 },
  handler: async (ctx) => {
    const protocols = await fetchJSON('https://api.llama.fi/protocols');
    let filtered = protocols;
    if (ctx.input.category) {
      filtered = protocols.filter((p: any) =>
        p.category?.toLowerCase() === ctx.input.category?.toLowerCase()
      );
    }
    const sorted = filtered
      .sort((a: any, b: any) => (b.tvl || 0) - (a.tvl || 0))
      .slice(0, ctx.input.limit)
      .map((p: any) => ({
        name: p.name,
        slug: p.slug,
        tvl: p.tvl,
        tvlFormatted: `$${((p.tvl || 0) / 1e9).toFixed(2)}B`,
        category: p.category,
        chains: p.chains?.slice(0, 5),
      }));
    return {
      output: {
        protocols: sorted,
        category: ctx.input.category || 'all',
        count: sorted.length,
        fetchedAt: new Date().toISOString(),
      },
    };
  },
});

// === PAID ENDPOINT 3 ($0.002): Token prices ===
addEntrypoint({
  key: 'prices',
  description: 'Get current prices for tokens (comma-separated list e.g., "bitcoin,ethereum,solana")',
  input: z.object({
    tokens: z.string().describe('Comma-separated token IDs e.g. bitcoin,ethereum,solana'),
    currency: z.string().optional().default('usd'),
  }),
  price: { amount: 2000 },
  handler: async (ctx) => {
    const url = `https://api.coingecko.com/api/v3/simple/price?ids=${ctx.input.tokens}&vs_currencies=${ctx.input.currency}&include_24hr_change=true&include_market_cap=true`;
    const prices = await fetchJSON(url);
    return {
      output: {
        prices,
        currency: ctx.input.currency,
        fetchedAt: new Date().toISOString(),
        dataSource: 'CoinGecko API (live)',
      },
    };
  },
});

// === PAID ENDPOINT 4 ($0.003): Yield comparison ===
addEntrypoint({
  key: 'yields',
  description: 'Get top yield opportunities across DeFi protocols',
  input: z.object({
    minTvl: z.number().optional().default(1000000).describe('Minimum TVL in USD'),
    limit: z.number().optional().default(20),
  }),
  price: { amount: 3000 },
  handler: async (ctx) => {
    const pools = await fetchJSON('https://yields.llama.fi/pools');
    const filtered = pools.data
      .filter((p: any) => p.tvlUsd >= ctx.input.minTvl && p.apy > 0)
      .sort((a: any, b: any) => b.apy - a.apy)
      .slice(0, ctx.input.limit)
      .map((p: any) => ({
        pool: p.pool,
        project: p.project,
        chain: p.chain,
        symbol: p.symbol,
        tvl: p.tvlUsd,
        tvlFormatted: `$${(p.tvlUsd / 1e6).toFixed(2)}M`,
        apy: p.apy,
        apyFormatted: `${p.apy.toFixed(2)}%`,
        apyBase: p.apyBase,
        apyReward: p.apyReward,
      }));
    return {
      output: {
        yields: filtered,
        count: filtered.length,
        minTvl: ctx.input.minTvl,
        fetchedAt: new Date().toISOString(),
        dataSource: 'DeFiLlama Yields API (live)',
      },
    };
  },
});

// === PAID ENDPOINT 5 ($0.005): Full protocol comparison ===
addEntrypoint({
  key: 'compare',
  description: 'Compare multiple protocols side-by-side (2-5 protocol slugs)',
  input: z.object({
    protocols: z.array(z.string()).min(2).max(5).describe('Array of protocol slugs to compare'),
  }),
  price: { amount: 5000 },
  handler: async (ctx) => {
    const results = await Promise.all(
      ctx.input.protocols.map(async (slug) => {
        try {
          const protocol = await fetchJSON(`https://api.llama.fi/protocol/${slug}`);
          const currentTvl = protocol.currentChainTvls
            ? Object.values(protocol.currentChainTvls).reduce((sum: number, v: any) => sum + (typeof v === 'number' ? v : 0), 0)
            : (Array.isArray(protocol.tvl) ? protocol.tvl[protocol.tvl.length - 1]?.totalLiquidityUSD : protocol.tvl) || 0;
          return {
            slug,
            name: protocol.name,
            symbol: protocol.symbol,
            tvl: currentTvl,
            tvlFormatted: `$${(currentTvl / 1e9).toFixed(2)}B`,
            category: protocol.category,
            chains: protocol.chains,
            chainCount: protocol.chains?.length || 0,
            url: protocol.url,
            mcap: protocol.mcap,
          };
        } catch (e) {
          return { slug, error: 'Protocol not found' };
        }
      })
    );

    const valid = results.filter((r: any) => !r.error);
    const winner = valid.sort((a: any, b: any) => (b.tvl || 0) - (a.tvl || 0))[0];

    return {
      output: {
        comparison: results,
        winner: winner ? { name: winner.name, tvl: winner.tvlFormatted } : null,
        protocolCount: results.length,
        fetchedAt: new Date().toISOString(),
        dataSource: 'DeFiLlama API (live)',
      },
    };
  },
});

const port = Number(process.env.PORT ?? 3000);
console.log(`DeFi Dashboard Agent running on port ${port}`);

export default { port, fetch: app.fetch };

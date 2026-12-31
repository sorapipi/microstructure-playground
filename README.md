# Microstructure Playground

[![Live Demo](https://img.shields.io/badge/Live_Demo-Launch_Playground-4f46e5?style=for-the-badge)](https://sorapipi.github.io/microstructure-playground/)
[![Deploy to GitHub Pages](https://github.com/sorapipi/microstructure-playground/actions/workflows/deploy.yml/badge.svg)](https://github.com/sorapipi/microstructure-playground/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-slate.svg)](LICENSE)

Cancel a queue of bids, send a sell order through the book and watch the spread widen. **Microstructure Playground** connects a Level 3 limit order book and six interacting Hawkes processes to experiments in market making, optimal execution and market data diagnostics. Seeded simulations and local CSV replay run entirely in your browser.

**[Try it live → https://sorapipi.github.io/microstructure-playground/](https://sorapipi.github.io/microstructure-playground/)**

![Lab 1 at 8.02 seconds after a cancellation storm and sell sweep, with depth, midprice, spread and Hawkes intensities](docs/screenshots/lab1-orderbook-cascade.png)

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/lab2-market-making.png" alt="Maker inventories, spread capture, inventory drag, VPIN and markout during a sell wave" />
      <br />
      <sub><strong>Lab 2 · Market making</strong> — At 11 seconds, the naive maker holds 20 units and Avellaneda–Stoikov holds 2. Both face the same sell wave.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/lab3-optimal-execution.png" alt="Four liquidation schedules, market impact, efficient frontier, Monte Carlo histogram and shortfall table" />
      <br />
      <sub><strong>Lab 3 · Optimal execution</strong> — Compare the cost of selling 10,000 shares immediately with the price risk of trading over a minute.</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <img src="docs/screenshots/lab4-stylized-facts.png" alt="Trade-sign autocorrelation, return tails, order flow imbalance regression and exponential Q–Q plot" />
      <br />
      <sub><strong>Lab 4 · Stylized facts</strong> — In this 300-second realization, lag-one sign correlation exceeds the shaded band and long waits exceed the fitted exponential quantiles.</sub>
    </td>
  </tr>
</table>

| Lab | Try this |
| --- | --- |
| 1 · Order book | Choose **Cancel-Driven Mini Flash Crash** (seed 475). Scrub from 7 to 8.02 s, then **Clear Shocks** and compare the spread. |
| 2 · Market making | Choose **Toxic Informed Sell Wave** (475). Pause at 11 s when VPIN reaches 0.75. Compare the two 10-second markouts. |
| 3 · Execution | Start with **Institutional Block Liquidation** (173). Switch the impact chart between TWAP and Almgren–Chriss, then set risk aversion to zero. |
| 4 · Diagnostics | Extend **Clustered Hawkes flow** (173) to 300 s. Compare sign memory and waiting times with **Independent Poisson flow** at the same duration. |
| Local CSV replay | In Lab 4, choose **Open CSV → Load Sample Hawkes CSV**. Change the OFI bin width and watch the fitted slope. |

> **Continuous-time stochastic systems**<br />
> Explore univariate, multivariate excitatory–inhibitory, hidden-confounder and 2D spatiotemporal ETAS models in **[point-process-playground](https://sorapipi.github.io/point-process-playground/)** ([GitHub](https://github.com/sorapipi/point-process-playground)). For production Python workloads, **[streamhawkes](https://github.com/sorapipi/streamhawkes)** provides `O(1)` streaming multivariate Hawkes burst detection (`pip install streamhawkes`).

## Local development

Use Node.js 24 and npm to match [CI](.github/workflows/deploy.yml).

```sh
npm ci
npm run dev
```

```sh
npm test
npm run typecheck
npm run build
npm run preview
```

The type check covers the app and a separate ES2022 engine build without DOM or Node types. On a push to `main` or a manual run, the Pages workflow installs locked dependencies, runs tests and type checks, builds and publishes `dist/`. Any static HTTP server can serve that directory under a project subpath. Fonts, KaTeX, icons and the simulation worker ship with the bundle. No backend is required.

## Reproduce, share and export

**Re-run** repeats the current settings and integer seed. Use the dice for another path. **Reset** restores the preset, including any preset shocks. In Labs 1–3, drag the time slider or a timeline to inspect a frame.

**Share** writes the active lab, preset, seed and parameters to a `#s=` URL fragment and tries to copy the link. If clipboard access fails, copy the address bar. The link includes Lab 1 shocks and the selected Lab 3 strategy. Playback time is omitted. Open another shared fragment in the same tab to change experiments. Share again after editing settings.

**Export** saves the current experiment in three formats.

| Format | Contents |
| --- | --- |
| PNG | Visible charts redrawn at 2× on a white background, with titles and legends. |
| CSV | Lab 1 event tape, Lab 2 maker frames, Lab 3 strategy slices or Lab 4 diagnostic series. |
| JSON | Versioned settings, engine inputs and results. **Local replay includes parsed observations.** Treat this file as private if the data is private. |

## Local CSV replay

In **Diagnostics → Open CSV**, drop a file, use the file picker or try a seeded sample. Parsing runs in a browser worker with zero upload. A shared link can regenerate a sample. For a private file it carries settings only. Reopen the file after a reload.

Include a header. Supply numeric timestamps in **seconds**, in nondecreasing order. Ties retain file order. The parser keeps the first **50,000 data rows** and warns on truncation. Prices and sizes must be positive. Two-sided quotes require bid below ask.

**L1 + Trade** accepts a best quote on each row. Omit the three trade columns together or leave all three blank on quote-only rows. Trade signs identify the aggressor (+1 buy, −1 sell).

```csv
timestamp,bid_px,bid_sz,ask_px,ask_sz,trade_px,trade_sz,trade_sign
0,99,10,101,12,,,
1,99,10,101,10,101,2,+1
2,99,7,101,10,99,3,-1
3,99,7,101,9,101,1,+1
```

**Event stream** aggregates resting quantity by price. Start with limits on both sides for quote diagnostics. A cancellation removes size at the named level. A trade records the aggressor and consumes available opposite liquidity through the reported price. This schema has no order IDs, so individual queue positions cannot be recovered.

```csv
timestamp,event_type,side,price,qty
0,limit,BUY,99,10
0,limit,SELL,101,12
1,trade,BUY,101,2
2,cancel,SELL,101,1
3,trade,SELL,99,3
```

## Models and measurements

### Lab 1 · L3 order book and Hawkes cascades

The [matching engine](src/engine/orderBook.ts) uses positive safe integers for price ticks and order quantities. Orders execute at the best available resting price, FIFO within each level. A market order can walk several levels. Its unfilled remainder never rests. A two-sided book always has best bid below best ask. The midpoint can land on a half tick. Each fill pairs equal aggressive and passive volume. For each order, aggressive fills, passive fills, cancellations, live quantity and unfilled remainder sum to the original size.

The [six channels](src/engine/hawkesOrderFlow.ts) are bid and ask limits, bid and ask cancellations, then market buys and sells. Column $j$ excites row $i$. The predictable intensity separates background, self-excitation and cross-excitation.

```math
H_{ij}(t)=\sum_{t_k^j<t}\alpha_{ij}e^{-\beta_{ij}(t-t_k^j)},
\qquad
\lambda_i(t)=\mu_i+H_{ii}(t)+\sum_{j\ne i}H_{ij}(t).
```

Ogata thinning starts with empty excitation. A scheduled shock interrupts the proposal clock and adds one channel jump, even when a cancellation storm removes several orders. Frames include jumps at the frame boundary. The stacked chart sums each component over all channels. **Clear Shocks** removes both preset and added pulses. An event-cap warning means the displayed path ends early.

For nonnegative $G_{ij}=\alpha_{ij}/\beta_{ij}$, the stationary regime requires $\rho(G)<1$. The engine bisects positive binary64 values. A probe $x$ exceeds the radius exactly when $xI-G$ is a nonsingular M-matrix. Common integer scaling and fraction-free Bareiss elimination test the signs of all leading principal minors exactly for the supplied doubles. The returned value is the greatest representable lower bound. The stability test uses it before display rounding.

### Lab 2 · Market making and adverse selection

[Both makers](src/engine/marketMaker.ts) replay the same external tape in separate books. A third book supplies the reference mid $m$, OFI and trade prints. The naive maker quotes a fixed half-spread. With inventory $q$, risk aversion $\gamma$, volatility $\sigma$ and liquidity parameter $\kappa$, Avellaneda–Stoikov uses reservation price $r$ and **full** spread $\delta$.

```math
r=m-q\gamma\sigma^2\tau,\qquad
\delta=\gamma\sigma^2\tau+\frac{2}{\gamma}\log(1+\gamma/\kappa).
```

The effective horizon is fixed in stationary mode and $\max(\tau_{\min},T-t)$ in finite mode. Bids round down from $r-\delta/2$ and asks round up from $r+\delta/2$. Quotes stay passive and sizes respect inventory limits.

For event $i$, let $f_i$ be the maker's signed fill quantity (positive for buys), $p_i$ its price, $m_{i-1}$ the pre-event mid and $q_i$ inventory **after** fills. From zero initial cash and inventory, marked PnL telescopes exactly.

```math
C_n+q_n m_n =
\underbrace{\sum_i f_i(m_{i-1}-p_i)}_{\text{spread capture}}+
\underbrace{\sum_i q_i(m_i-m_{i-1})}_{\text{inventory drag}}.
```

- **Markout** at horizon $h$ is $\sum_i f_i[m(t_i+h)-p_i]/\sum_i |f_i|$ over fills with an observable horizon. The right-continuous mid includes all ties. Negative values indicate adverse selection.
- **Cont–Kukanov–Stoikov OFI** adds new best size on improvement, subtracts old size on deterioration and takes the size difference at unchanged price. Compute this on each side, subtract the ask contribution from the bid contribution and sum over the frame.
- **VPIN** splits prints at equal-volume bucket boundaries using exact aggressor signs. It averages $|V_b-V_s|/V$ over up to eight completed 40-unit buckets. The partial bucket is excluded. Amber starts at 0.50 and red at 0.75.

### Lab 3 · Optimal execution and market impact

The [execution engine](src/engine/optimalExecution.ts) compares an immediate sweep, TWAP, percentage of volume (POV) and Almgren–Chriss. For parent size $Q$, let $\tau=T/N$, $x_k$ be shares remaining after slice $k$, and $n_k=x_{k-1}-x_k$. With permanent coefficient $\gamma$ and temporary coefficient $\eta$, require $\tilde\eta=\eta-\gamma\tau/2>0$.

```math
u=2\,\mathrm{asinh}\!\left(\frac12\sqrt{\frac{\lambda\sigma^2\tau^2}{\tilde\eta}}\right),
\qquad x_k^*=Q\frac{\sinh((N-k)u)}{\sinh(Nu)}.
```

Zero risk aversion gives linear holdings (TWAP). Rounding holdings before differencing conserves the parent quantity. POV targets $p/(1-p)$ times external slice volume, rounded and capped by inventory, and completes any remainder in the last slice.

Trades execute at slice open. The fundamental moves at the close by a Gaussian increment with variance $\sigma^2\tau$. Obizhaeva–Wang impact starts at zero, decays as $I_k^-=e^{-\rho\tau}I_{k-1}^+$ and jumps to $I_k^+=I_k^-+\kappa n_k$. Here $\kappa$ is in **ticks/share**. Only earlier slices contribute carry to the current trade. A sweep therefore pays zero carry.

For side $d=+1$ on buys and $-1$ on sells, half-spread $a$ and fundamental $F$, positive implementation shortfall (IS) is a cost.

```math
\mathrm{IS}=\frac{\gamma Q^2}{2}
 +aQ+\frac{\tilde\eta}{\tau}\sum_k n_k^2
 +\sum_k n_k I_k^-
 +d\sum_k n_k(F_{k-1}-F_0).
```

The table separates permanent impact, temporary impact plus spread, OW carry and timing noise. Multiply by $10^4/(QF_0)$ for basis points. In JSON, `temporaryAndSpreadCost` already includes `transientCost`.

The continuous frontier plots the first three terms of the formula against standard deviation, with variance $\sigma^2\tau\sum_{k=1}^{N-1}x_k^2$. Its integer strategy markers use the first volume path. Both exclude OW. The Monte Carlo histogram includes OW, resamples POV with each volume path and marks the median and 95th percentile.

### Lab 4 · Stylized facts

[Diagnostics](src/engine/stylizedFacts.ts) count each filled simulated market order once at its volume-weighted price, even if it sweeps several levels. [CSV replay](src/engine/csvReplay.ts) counts each trade row separately, including tied timestamps and signs. Return and OFI bins start at the first two-sided quote and use complete intervals $(t,t+w]$ with the last quote at each boundary.

- **Sign memory.** For centered signs $z_i$, the ACF at lag $k$ is $\sum_{i=k+1}^n z_i z_{i-k}/\sum_i z_i^2$. The shaded Bartlett white-noise reference is $\pm1.96/\sqrt n$. The displayed power-law exponent is the negative log–log slope over positive correlations when lag one clears the upper band and a fit is available.
- **Return tails.** Midprice log returns are centered and scaled by their sample standard deviation. The empirical $\Pr(|Z|>z)$ is compared with $\mathrm{erfc}(z/\sqrt2)$. For descending absolute standardized returns $y_i$, the Hill estimate is $k/\sum_{i=1}^k\log(y_i/y_{k+1})$, with $k=\max(5,\lfloor n/10\rfloor)$. Insufficient nonzero returns or a degenerate tail leave it unavailable.
- **Price impact.** OLS fits $\Delta m=b+\lambda\,\mathrm{OFI}+\varepsilon$ with an intercept across bins. Kyle's $\lambda$ here measures price change per unit of best-quote imbalance. It depends on the sampling interval and price units.
- **Arrivals.** The Q–Q plot uses positive gaps between consecutive events, including quote updates. Ties are counted and excluded from the gap fit. The exponential MLE is $1/\bar g$. The two-sided KS statistic compares both sides of each empirical CDF step. Its asymptotic p-value uses the ordinary Kolmogorov reference and can be conservative because the rate was fitted on the same gaps.

## License

[MIT](LICENSE). Third-party packages and fonts retain their respective licenses.

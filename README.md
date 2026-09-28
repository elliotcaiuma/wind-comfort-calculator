# Wind Comfort Calculator

_Pedestrian wind comfort in your browser — upload a building, see the Lawson category._

> **Status: in development (Phase 0).** Full launch README lands in Phase 4.

Interactive web demo of pedestrian-level wind comfort around buildings:
streamlines colored by velocity, live [Lawson LDDC](https://en.wikipedia.org/wiki/Wind_comfort)
comfort category, pressure coefficient (Cp) and facade pressure statistics.

Built with a real CFD pipeline: OpenFOAM (`simpleFoam`) → regular-grid sampling →
SHA256-keyed cache → browser viewer (three.js).

- `PLAN.md` — top-level spec
- `IMPLEMENTATION_PLAN.md` — full phased plan
- `PHASE-0.md` — current phase detail

## Quick start (developer)

```bash
npm install
npm run dev        # viewer dev server (once app/ has content)
npm test           # TS + Python (WSL) tests
npm run health     # build-health check
```

## License

MIT — see [LICENSE](LICENSE). Independent implementation; CFD metrics follow the
public Lawson LDDC criteria. No proprietary code is included.

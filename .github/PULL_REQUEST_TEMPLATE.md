## Summary

<!-- Briefly describe what changed and why. -->

## Related Issue

<!-- Fixes # -->

## Checklist

- [ ] Contribution is original work submitted under Apache-2.0 (`LICENSE` / `CONTRIBUTING.md`). Add `Signed-off-by:` if using DCO 1.1 (`git commit -s`).
- [ ] `npm run validate` passes (`typecheck`, `check:portable`, `check:plugin-bundle`, `validate:okf`, and `tests/*.test.ts`).
- [ ] `npm run check:bundle` passes (Cloudflare Workers dry-run bundle stays under 1 MB).
- [ ] If `src/tools.ts` changed: corresponding `schemas/*.schema.json` files are synced and contain zero prohibited phrasing.
- [ ] If formulas, constants, or tool contracts changed: `docs/` and `skills/` stay consistent.
- [ ] No runtime dependencies, `node:*` imports, secrets, personal GPX data, or restricted third-party tokens were introduced.

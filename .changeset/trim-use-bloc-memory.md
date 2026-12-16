---
'@blac/react': patch
---

Reduce the memory retained by `useBloc` in automatic tracking and select mode. Hooks reuse subscription and ownership data, create dependency callbacks on demand and release render captures when there are no dependencies to replay.

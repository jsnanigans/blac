---
title: Signals
description: Send one-time events to listeners in the same registry and clean them up with their owner.
---

Use a signal when something **happened** and only current listeners need to know. For example, an account switch might close open menus. Store the current account in state so a component mounted later can still read it.

## Choose a communication method

| Need                                                  | Use                                             |
| ----------------------------------------------------- | ----------------------------------------------- |
| Read another bloc’s current state or call its methods | [`depend(Type)`](/docs/core/bloc-communication) |
| React to changes in state from outside a bloc         | [`watch`](/docs/core/watch)                     |
| Notify current listeners without saving a value       | `defineSignal`                                  |

## Send an event

Define the signal once and import that same object wherever you use it. The name helps identify handler errors. Creating a second signal with the same name creates an independent set of listeners.

```ts twoslash
import { defineSignal } from '@blac/core';

const switched = defineSignal<{ accountId: string }>('account-switched');
const stop = switched.subscribe(({ accountId }) => {
  console.log('Switched to', accountId);
});

switched.emit({ accountId: 'work' });
stop();
```

Handlers run synchronously in subscription order. A handler that subscribes during delivery waits until the next event. A listener removed before its turn is skipped. Late subscribers receive no replay.

## Let a bloc own the subscription

```ts twoslash
import { Cubit, defineSignal } from '@blac/core';
const switched = defineSignal<{ accountId: string }>('account-switched');
// ---cut---
class MenuCubit extends Cubit<{ open: boolean }> {
  constructor() {
    super({ open: false });
    switched.on(this, () => this.patch({ open: false }));
  }
}
```

`on(owner, handler)` follows the owner’s registry and stops on disposal. The returned function also lets you stop early. A kept-alive owner still receives events while inactive. For active periods only, subscribe in `onActivate(signal)` with `{ signal, registry: this.$blac.registry }`.

## Scope delivery

`subscribe` and `emit` default to the active module registry. In a React subtree, obtain the registry from `useRegistry()` and pass it to both sides. Subscribe in an effect and return the unsubscribe function. On the server, pass the [request registry](/docs/integrations/ssr) explicitly.

```ts twoslash
import { defineSignal, StateContainerRegistry } from '@blac/core';
const switched = defineSignal<{ accountId: string }>('account-switched');
// ---cut---
const registry = new StateContainerRegistry();
const controller = new AbortController();
switched.subscribe(console.log, { registry, signal: controller.signal });
switched.emit({ accountId: 'work' }, registry);
controller.abort();
registry.destroy();
```

Aborting stops this subscription. Destroying the registry stops every signal subscription in that registry. For cancellation of ongoing work, see [Cubit lifetimes](/docs/core/cubit#lifecycle-args-and-deps).

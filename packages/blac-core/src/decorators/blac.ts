import { BLAC_STATIC_PROPS } from '../constants';
import type { EqualityFn } from '../config';

/**
 * Configuration options for the `@blac` decorator. Any combination may be
 * given at once.
 */
export interface BlacOptions {
  /**
   * Keep the bloc alive when its ref count reaches 0. `false` turns off a
   * `keepAlive` inherited from a base class.
   */
  keepAlive?: boolean;
  /** Require explicit construction args or a matching React provider. Inherited unless disabled. */
  requiresArgs?: boolean;
  /**
   * Give each `useBloc` mount its own private instance, disposed when that
   * component unmounts. Applies to `useBloc` only; `ensure`/`acquire` still
   * resolve the shared instance. `false` turns off an `isolated` inherited
   * from a base class.
   *
   * The instance belongs to a committed mount. A first render that suspends
   * is discarded by React and its retry gets a new instance, so a component
   * must not suspend on a promise owned by its own isolated bloc.
   */
  isolated?: boolean;
  /** Exclude bloc from DevTools tracking (prevents infinite loops) */
  excludeFromDevTools?: true;
  /**
   * Override the global equality check for this bloc.
   * Return `true` to skip the emit (states considered equal).
   */
  equality?: EqualityFn;
  /**
   * Override the default structural-hash identity key.
   * The function receives `args` and returns the instance key string.
   * Distinct return values → distinct instances; identical values → shared instance.
   * Non-identity fields can be excluded so they don't fork new instances.
   */
  key?: (args: any) => string;
  /**
   * Explicit, minification-safe identity for this bloc class. Falls back to
   * `constructor.name` when unset, which collides across classes once a
   * minifier shortens class names.
   */
  name?: string;
}

/**
 * Decorator to configure StateContainer classes.
 *
 * @example Decorator syntax (requires experimentalDecorators or TC39 decorators)
 * ```ts
 * @blac({ keepAlive: true })
 * class AuthBloc extends Cubit<AuthState> {}
 *
 * @blac({ excludeFromDevTools: true })
 * class InternalBloc extends Cubit<InternalState> {}
 *
 * @blac({ keepAlive: true, key: (args) => args.userId })
 * class UserBloc extends Cubit<UserState> {}
 * ```
 *
 * @example Function syntax (no decorator support needed)
 * ```ts
 * const AuthBloc = blac({ keepAlive: true })(
 *   class extends Cubit<AuthState> {}
 * );
 * ```
 */
export function blac(options: BlacOptions) {
  return function <T extends new (...args: any[]) => any>(
    target: T,
    _context?: ClassDecoratorContext,
  ): T {
    if (options.keepAlive !== undefined) {
      (target as any)[BLAC_STATIC_PROPS.KEEP_ALIVE] = options.keepAlive;
    }
    if (options.requiresArgs !== undefined) {
      (target as any)[BLAC_STATIC_PROPS.REQUIRES_ARGS] = options.requiresArgs;
    }
    if (options.isolated !== undefined) {
      (target as any)[BLAC_STATIC_PROPS.ISOLATED] = options.isolated;
    }
    if (options.excludeFromDevTools) {
      (target as any)[BLAC_STATIC_PROPS.EXCLUDE_FROM_DEVTOOLS] = true;
    }
    if (typeof options.equality === 'function') {
      (target as any)[BLAC_STATIC_PROPS.EQUALITY] = options.equality;
    }
    if (typeof options.key === 'function') {
      (target as any)[BLAC_STATIC_PROPS.KEY] = options.key;
    }
    if (typeof options.name === 'string') {
      (target as any)[BLAC_STATIC_PROPS.BLAC_NAME] = options.name;
    }
    return target;
  };
}

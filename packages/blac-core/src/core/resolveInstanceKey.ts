import { BLAC_STATIC_PROPS, BLAC_ERROR_PREFIX } from '../constants';
import { getBlacName, getStaticProp, getClassKey } from '../utils/static-props';
import type {
  ExtractArgs,
  StateContainerConstructor,
} from '../types/utilities';
import { structuralKey } from '../utils/structural-key';

/** @internal Validate acquisition without changing key-only queries or release. */
export function assertArgs(
  Type: StateContainerConstructor,
  args: unknown,
  caller: string,
): void {
  if (
    args !== undefined ||
    getStaticProp<boolean>(Type, BLAC_STATIC_PROPS.REQUIRES_ARGS) !== true
  )
    return;
  const name = getBlacName(Type);
  const hint =
    caller === 'useBloc'
      ? ' Pass args or wrap the consumer in <BlocProvider bloc={' +
        name +
        '} args={...}>.'
      : '';
  throw new Error(
    BLAC_ERROR_PREFIX + ' ' + name + ' requires args in ' + caller + '.' + hint,
  );
}

/**
 * The single source of keying: `static key(args)` \> structural hash of
 * `args` \> the default key. Acquire and release must both use it so a ref is
 * dropped under the key it was taken.
 * @public
 */
export function resolveInstanceKey<T extends StateContainerConstructor>(
  BlocClass: T,
  args?: ExtractArgs<T>,
): string {
  const keyFn = getClassKey(BlocClass);
  return keyFn ? keyFn(args) : structuralKey(args);
}

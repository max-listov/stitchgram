import type {
  ActivityEntry,
  Approval,
  WindowPlace,
  WindowScreen,
  WindowShown,
} from '@stitchgram/shared';
import { findMacosWindowItem, type MacosWindowItem } from 'stitchkit/service-host/macos';

/** What the service has now, as far as a place of the window can name it. */
export interface Known {
  /** Null: there is no such record. */
  entry(id: number): ActivityEntry | null;
  callers(): readonly { name: string }[];
  /** Writes that wait for the owner. */
  approvals(): readonly Approval[];
}
interface Thing extends MacosWindowItem {
  place: Partial<WindowPlace>;
}

const NOWHERE = { entry: null, caller: null, request: null };
export const requestPlace = (id: string): WindowPlace => ({
  ...NOWHERE,
  screen: 'access',
  request: id,
});
const titled = (operation: string, chat: string | null) =>
  chat ? `${operation} · ${chat}` : operation;
const entryName = ({ operation, targetTitle, target }: ActivityEntry) =>
  titled(operation, targetTitle ?? target);
const requestName = ({ operation, chat }: Approval) => titled(operation, chat.title);

/** Everything that the screen can open by a name. A record of the journal has only its number. */
function thingsOf(screen: WindowScreen, known: Known): Thing[] {
  if (screen === 'activity')
    return known
      .callers()
      .map(({ name }) => ({ id: name, name, place: { caller: name } }));
  if (screen === 'access')
    return known.approvals().map((request) => ({
      id: request.id,
      name: requestName(request),
      aliases: [request.key.name],
      place: { request: request.id },
    }));
  return [];
}

/** The exact place that somebody named in words. A name that fits several things opens none of them. */
export function placeOf(
  screen: WindowScreen,
  item: string | undefined,
  known: Known,
): WindowPlace {
  const nowhere: WindowPlace = { ...NOWHERE, screen };
  if (item === undefined) return nowhere;
  const entry =
    screen === 'activity' && /^[1-9]\d{0,14}$/.test(item)
      ? known.entry(Number(item))
      : null;
  if (entry) return { ...nowhere, entry: entry.id };
  return { ...nowhere, ...findMacosWindowItem(thingsOf(screen, known), item).place };
}

/** The words for what is open. Something that the service does not know any more names nothing. */
export function itemOf(place: WindowPlace, known: Known): WindowShown['item'] {
  const entry = place.entry === null ? null : known.entry(place.entry);
  if (entry) return { id: String(entry.id), name: entryName(entry) };
  if (place.caller !== null) return { id: place.caller, name: place.caller };
  const request = known.approvals().find(({ id }) => id === place.request);
  return request ? { id: request.id, name: requestName(request) } : null;
}

/** Online PCs first, so the one you can use is never hidden at the end; otherwise the original order is kept. */
export const onlineFirst = <T extends { online: boolean }>(pcs: T[]): T[] => [...pcs].sort((a, b) => Number(b.online) - Number(a.online));

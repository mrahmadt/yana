import { requireOptionalNativeModule } from 'expo';

// The newest photos of an iPhone (modules/recent-photos). Android has none of it: Google Play keeps the access to all
// photos for apps that cannot do without.
type RecentPhotos = {
  list(): Promise<{ asked: boolean; allowed: boolean; photos: { id: string; name: string; picture: string }[] }>;
  photo(id: string): Promise<string>;
};
const native = requireOptionalNativeModule<RecentPhotos>('RecentPhotos');

export async function recentPhotos() {
  if (!native) throw new Error('This phone does not give its photos');
  return native.list();
}

export async function recentPhoto(id: unknown) {
  if (!native || typeof id !== 'string') throw new Error('There is no such photo');
  return native.photo(id);
}

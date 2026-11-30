import { File, Paths } from 'expo-file-system';

export function fileFormData(message: string): FormData {
  const text = new File(Paths.cache, 'relay-host-fixture.txt');
  text.create({ overwrite: true }); text.write('Host-owned fixture\n');
  const image = new File(Paths.cache, 'relay-host-fixture.png');
  image.create({ overwrite: true }); image.write(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 96, 96, 96, 248, 15, 0, 1, 4, 1, 0, 95, 229, 195, 75, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]));
  const form = new FormData();
  form.append('message', message); form.append('tag', 'one'); form.append('tag', 'two');
  form.append('document', { uri: text.uri, name: 'notes.txt', type: 'text/plain' } as unknown as Blob);
  form.append('photo', { uri: image.uri, name: 'pixel 雪.png', type: 'image/png' } as unknown as Blob);
  return form;
}

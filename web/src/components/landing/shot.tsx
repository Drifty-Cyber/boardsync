import { getImageProps, type StaticImageData } from "next/image";

/** One screenshot in the visitor's colour scheme; only the matching file is downloaded. */
export function Shot({ light, dark, alt, sizes }: { light: StaticImageData; dark: StaticImageData; alt: string; sizes: string }) {
  const { props: night } = getImageProps({ src: dark, alt, sizes });
  const { props: day } = getImageProps({ src: light, alt, sizes });
  return (
    <picture>
      <source media="(prefers-color-scheme: dark)" srcSet={night.srcSet} sizes={sizes} />
      {/* eslint-disable-next-line jsx-a11y/alt-text -- getImageProps supplies alt and the optimised sources. */}
      <img {...day} />
    </picture>
  );
}

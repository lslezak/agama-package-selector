// The product logo of Agama's page header (§8.5), served by Agama from assets/logos/.

import { useEffect, useState } from "react";
import { useDarkTheme } from "../theme.ts";
import { INSTALLER_URL } from "./StateViews.tsx";

export function ProductLogo({ icon }: { icon: string }) {
  const dark = useDarkTheme();
  // Like Agama: prefer "<name>-dark.svg" on the dark theme; most products do not ship one.
  const [useDark, setUseDark] = useState(dark);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    setUseDark(dark);
    setMissing(false);
  }, [dark, icon]);

  if (missing) return null;
  const file = useDark ? icon.replace(/(\.[^.]*)?$/, "-dark$1") : icon;
  // Decorative: the product name is next to it.
  return (
    <img
      className="aps-product-logo"
      src={`${INSTALLER_URL}assets/logos/${file}`}
      alt=""
      onError={() => (useDark ? setUseDark(false) : setMissing(true))}
    />
  );
}

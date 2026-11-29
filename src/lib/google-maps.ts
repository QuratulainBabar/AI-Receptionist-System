/** Browser Google Maps JS loader. Key comes from VITE_GOOGLE_MAPS_API_KEY (keep empty until set). */

export type ClinicMapAddressParts = {
  line1?: string;
  line2?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  country?: string;
};

export type ClinicMapCoords = {
  lat: number;
  lng: number;
};

declare global {
  interface Window {
    google?: typeof google;
    __aiReceptionistGoogleMapsPromise?: Promise<typeof google.maps>;
  }
}

export function getGoogleMapsApiKey() {
  return (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined)?.trim() || "";
}

export function buildMapsDirectionsUrl(lat: number, lng: number) {
  return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
}

export function loadGoogleMaps(): Promise<typeof google.maps> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Google Maps is only available in the browser."));
  }
  if (window.google?.maps?.places) {
    return Promise.resolve(window.google.maps);
  }
  if (window.__aiReceptionistGoogleMapsPromise) {
    return window.__aiReceptionistGoogleMapsPromise;
  }

  const apiKey = getGoogleMapsApiKey();
  if (!apiKey) {
    return Promise.reject(new Error("MISSING_API_KEY"));
  }

  window.__aiReceptionistGoogleMapsPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>("script[data-ai-receptionist-maps]");
    if (existing) {
      existing.addEventListener("load", () => {
        if (window.google?.maps) resolve(window.google.maps);
        else reject(new Error("Google Maps failed to load."));
      });
      existing.addEventListener("error", () => reject(new Error("Google Maps failed to load.")));
      return;
    }

    const script = document.createElement("script");
    script.dataset.aiReceptionistMaps = "1";
    script.async = true;
    script.defer = true;
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&libraries=places&v=weekly`;
    script.onload = () => {
      if (window.google?.maps) resolve(window.google.maps);
      else reject(new Error("Google Maps failed to load."));
    };
    script.onerror = () => reject(new Error("Google Maps failed to load."));
    document.head.appendChild(script);
  });

  return window.__aiReceptionistGoogleMapsPromise;
}

function componentValue(
  components: google.maps.GeocoderAddressComponent[] | undefined,
  type: string,
  short = false,
) {
  const match = components?.find((part) => part.types.includes(type));
  if (!match) return "";
  return (short ? match.short_name : match.long_name)?.trim() || "";
}

export function addressPartsFromPlace(
  place: google.maps.places.PlaceResult | google.maps.GeocoderResult,
): ClinicMapAddressParts {
  const components = place.address_components;
  const streetNumber = componentValue(components, "street_number");
  const route = componentValue(components, "route");
  const line1 = [streetNumber, route].filter(Boolean).join(" ").trim() || place.formatted_address || "";
  return {
    line1,
    city:
      componentValue(components, "locality") ||
      componentValue(components, "postal_town") ||
      componentValue(components, "sublocality") ||
      "",
    state: componentValue(components, "administrative_area_level_1", true),
    postalCode: componentValue(components, "postal_code"),
    country: componentValue(components, "country"),
  };
}

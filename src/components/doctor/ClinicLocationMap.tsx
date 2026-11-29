import { useEffect, useRef, useState } from "react";
import { ExternalLink, MapPin, Search, X } from "lucide-react";
import { Button, Field, Input } from "@/components/ui/primitives";
import {
  addressPartsFromPlace,
  buildMapsDirectionsUrl,
  getGoogleMapsApiKey,
  loadGoogleMaps,
  type ClinicMapAddressParts,
  type ClinicMapCoords,
} from "@/lib/google-maps";

type ClinicLocationMapProps = {
  latitude: number | null;
  longitude: number | null;
  onCoordsChange: (coords: ClinicMapCoords | null) => void;
  onAddressFromPlace?: (parts: ClinicMapAddressParts) => void;
};

const DEFAULT_CENTER = { lat: 39.8283, lng: -98.5795 };

export function ClinicLocationMap({
  latitude,
  longitude,
  onCoordsChange,
  onAddressFromPlace,
}: ClinicLocationMapProps) {
  const mapHostRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const mapRef = useRef<google.maps.Map | null>(null);
  const markerRef = useRef<google.maps.Marker | null>(null);
  const geocoderRef = useRef<google.maps.Geocoder | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "missing_key" | "error">(
    "idle",
  );
  const [error, setError] = useState("");

  const hasPin = latitude != null && longitude != null;
  const directionsUrl = hasPin ? buildMapsDirectionsUrl(latitude!, longitude!) : null;

  useEffect(() => {
    let cancelled = false;
    const apiKey = getGoogleMapsApiKey();
    if (!apiKey) {
      setStatus("missing_key");
      return;
    }

    setStatus("loading");
    void loadGoogleMaps()
      .then((maps) => {
        if (cancelled || !mapHostRef.current) return;

        const center =
          latitude != null && longitude != null
            ? { lat: latitude, lng: longitude }
            : DEFAULT_CENTER;

        const map = new maps.Map(mapHostRef.current, {
          center,
          zoom: latitude != null && longitude != null ? 15 : 4,
          mapTypeControl: false,
          streetViewControl: false,
          fullscreenControl: false,
        });
        mapRef.current = map;
        geocoderRef.current = new maps.Geocoder();

        const marker = new maps.Marker({
          map,
          position: latitude != null && longitude != null ? center : undefined,
          draggable: true,
          visible: latitude != null && longitude != null,
        });
        markerRef.current = marker;

        marker.addListener("dragend", () => {
          const position = marker.getPosition();
          if (!position) return;
          onCoordsChange({ lat: position.lat(), lng: position.lng() });
        });

        map.addListener("click", (event: google.maps.MapMouseEvent) => {
          if (!event.latLng) return;
          marker.setVisible(true);
          marker.setPosition(event.latLng);
          onCoordsChange({ lat: event.latLng.lat(), lng: event.latLng.lng() });
        });

        if (searchInputRef.current && maps.places) {
          const autocomplete = new maps.places.Autocomplete(searchInputRef.current, {
            fields: ["geometry", "formatted_address", "address_components", "name"],
          });
          autocomplete.bindTo("bounds", map);
          autocomplete.addListener("place_changed", () => {
            const place = autocomplete.getPlace();
            const location = place.geometry?.location;
            if (!location) {
              setError("That place has no map location. Try another search result.");
              return;
            }
            setError("");
            map.panTo(location);
            map.setZoom(16);
            marker.setVisible(true);
            marker.setPosition(location);
            onCoordsChange({ lat: location.lat(), lng: location.lng() });
            onAddressFromPlace?.(addressPartsFromPlace(place));
            if (place.formatted_address) setSearchQuery(place.formatted_address);
          });
        }

        setStatus("ready");
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof Error && err.message === "MISSING_API_KEY") {
          setStatus("missing_key");
          return;
        }
        setStatus("error");
        setError(err instanceof Error ? err.message : "Unable to load Google Maps.");
      });

    return () => {
      cancelled = true;
      markerRef.current = null;
      mapRef.current = null;
    };
    // Initialize once; pin sync handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const marker = markerRef.current;
    if (!map || !marker || status !== "ready") return;

    if (latitude == null || longitude == null) {
      marker.setVisible(false);
      return;
    }

    const position = { lat: latitude, lng: longitude };
    marker.setVisible(true);
    marker.setPosition(position);
    map.panTo(position);
  }, [latitude, longitude, status]);

  async function searchManually() {
    const query = searchQuery.trim();
    if (!query || !geocoderRef.current || !mapRef.current || !markerRef.current) return;
    setError("");
    geocoderRef.current.geocode({ address: query }, (results, geocodeStatus) => {
      if (geocodeStatus !== "OK" || !results?.[0]?.geometry?.location) {
        setError("No matching location found. Try a fuller street address.");
        return;
      }
      const place = results[0];
      const location = place.geometry.location;
      mapRef.current?.panTo(location);
      mapRef.current?.setZoom(16);
      markerRef.current?.setVisible(true);
      markerRef.current?.setPosition(location);
      onCoordsChange({ lat: location.lat(), lng: location.lng() });
      onAddressFromPlace?.(addressPartsFromPlace(place));
    });
  }

  function clearPin() {
    markerRef.current?.setVisible(false);
    onCoordsChange(null);
    setSearchQuery("");
    setError("");
  }

  return (
    <div className="space-y-3 rounded-xl border border-sky-100 bg-sky-50/30 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-[12.5px] font-semibold text-slate-800">Map location</p>
          <p className="mt-0.5 text-[12px] text-slate-500">
            Search for the clinic, then drag the pin to fine-tune. Optional for virtual clinics.
          </p>
        </div>
        {hasPin ? (
          <Button type="button" variant="outline" size="sm" onClick={clearPin}>
            <X className="size-3.5" />
            Clear pin
          </Button>
        ) : null}
      </div>

      {status === "missing_key" ? (
        <p className="rounded-xl border border-dashed border-amber-200 bg-amber-50/70 px-3.5 py-3 text-[12.5px] text-amber-900">
          Google Maps is not configured yet. Set <span className="font-mono">VITE_GOOGLE_MAPS_API_KEY</span>{" "}
          in the frontend <span className="font-mono">.env</span> (leave empty until you add your key), then
          restart the Vite app. Address fields still work without the map.
        </p>
      ) : null}

      {status !== "missing_key" ? (
        <>
          <Field label="Search clinic location">
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                ref={searchInputRef}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void searchManually();
                  }
                }}
                placeholder="Search address or place name…"
              />
              <Button
                type="button"
                variant="outline"
                disabled={status !== "ready" || !searchQuery.trim()}
                onClick={() => void searchManually()}
              >
                <Search className="size-4" />
                Search
              </Button>
            </div>
          </Field>

          <div
            ref={mapHostRef}
            className="h-[280px] w-full overflow-hidden rounded-xl border border-sky-200 bg-slate-100"
          />

          {status === "loading" ? (
            <p className="text-[12.5px] text-muted-foreground">Loading Google Maps…</p>
          ) : null}
          {error ? <p className="text-[12.5px] text-destructive">{error}</p> : null}

          <div className="flex flex-wrap items-center gap-3 text-[12.5px] text-slate-600">
            {hasPin ? (
              <>
                <span className="inline-flex items-center gap-1.5 font-mono text-[12px]">
                  <MapPin className="size-3.5 text-blue-600" />
                  {latitude!.toFixed(6)}, {longitude!.toFixed(6)}
                </span>
                {directionsUrl ? (
                  <a
                    href={directionsUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 font-semibold text-blue-700 hover:underline"
                  >
                    <ExternalLink className="size-3.5" />
                    Open patient directions
                  </a>
                ) : null}
              </>
            ) : (
              <span>No pin set yet. Search or click the map to place one.</span>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}

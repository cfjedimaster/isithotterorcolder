import type { Config } from "@netlify/functions";

interface GeocodioPayload {
  error?: string;
  results?: Array<{
    formatted_address?: string;
    location?: {
      lat: number;
      lng: number;
    };
  }>;
}

export default async (req: Request): Promise<Response> => {
  const key = Netlify.env.get("GEOCODIO_API_KEY");
  if (!key) {
    return Response.json(
      { error: "Geocoding service is not configured." },
      { status: 500 },
    );
  }

  const address = new URL(req.url).searchParams.get("q")?.trim();
  if (!address) {
    return Response.json(
      { error: "Enter a location to compare." },
      { status: 400 },
    );
  }

  const url = new URL("https://api.geocod.io/v1.12/geocode");
  url.searchParams.set("q", address);
  url.searchParams.set("api_key", key);

  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(10_000),
    });
    const payload = (await response.json()) as GeocodioPayload;

    if (!response.ok) {
      const status =
        response.status >= 400 && response.status < 600 ? response.status : 502;
      return Response.json(
        { error: payload.error || "Geocoding failed." },
        { status },
      );
    }

    const result = payload.results?.[0];
    if (!result?.location) {
      return Response.json(
        { error: "No matching location was found for that address." },
        { status: 404 },
      );
    }

    return Response.json({
      label: result.formatted_address,
      lat: result.location.lat,
      lng: result.location.lng,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      return Response.json(
        { error: "Geocoding lookup timed out." },
        { status: 504 },
      );
    }

    console.error("Geocoding error:", error);
    return Response.json(
      { error: "Unable to geocode that location right now." },
      { status: 502 },
    );
  }
};

export const config: Config = {
  path: "/api/geocode",
  method: ["GET"],
};

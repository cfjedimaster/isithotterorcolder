import type { Config } from "@netlify/functions";

interface WeatherRequestBody {
  lat?: number;
  lng?: number;
  unixSeconds?: number;
}

interface PirateWeatherPayload {
  error?: string;
  timezone?: string;
  daily?: {
    data?: Array<{
      temperatureMax?: number;
      temperatureMin?: number;
    }>;
  };
}

export default async (req: Request): Promise<Response> => {
  const key =
    Netlify.env.get("PIRATE_WEATHER_API_KEY") || Netlify.env.get("PIRATE");

  if (!key) {
    return Response.json(
      { error: "Weather service is not configured." },
      { status: 500 },
    );
  }

  let body: WeatherRequestBody;
  try {
    body = (await req.json()) as WeatherRequestBody;
  } catch {
    return Response.json(
      { error: "Invalid JSON request body." },
      { status: 400 },
    );
  }

  const { lat, lng, unixSeconds } = body;
  if (
    typeof lat !== "number" ||
    !Number.isFinite(lat) ||
    typeof lng !== "number" ||
    !Number.isFinite(lng) ||
    typeof unixSeconds !== "number" ||
    !Number.isFinite(unixSeconds)
  ) {
    return Response.json(
      { error: "Valid lat, lng, and unixSeconds values are required." },
      { status: 400 },
    );
  }

  const timestamp = Math.round(unixSeconds);
  const url = new URL(
    `https://timemachine.pirateweather.net/forecast/${key}/${lat},${lng},${timestamp}`,
  );
  url.searchParams.set("units", "us");
  url.searchParams.set("exclude", "minutely,hourly,alerts,flags");

  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(15_000),
    });
    const payload = (await response.json()) as PirateWeatherPayload;

    if (!response.ok) {
      const status =
        response.status >= 400 && response.status < 600 ? response.status : 502;
      return Response.json(
        { error: payload.error || "Weather lookup failed." },
        { status },
      );
    }

    const day = payload.daily?.data?.[0];
    if (!day) {
      return Response.json(
        { error: "Weather data did not include a daily summary." },
        { status: 502 },
      );
    }

    return Response.json({
      timezone: payload.timezone,
      high: day.temperatureMax,
      low: day.temperatureMin,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      return Response.json(
        { error: "Weather lookup timed out." },
        { status: 504 },
      );
    }

    console.error("Weather lookup error:", error);
    return Response.json(
      { error: "Unable to fetch weather data right now." },
      { status: 502 },
    );
  }
};

export const config: Config = {
  path: "/api/weather",
  method: ["POST"],
};

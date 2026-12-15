// [Layer: Backend/Helpers/Infrastructure]
// Responsibility: Implements the official Google Open Location Code (Plus Codes) specification:
// base-20 encoding/decoding with 5x4 grid refinement, municipal shortening, nearest-area prefix recovery,
// coordinate matching, and LocationLabel formatting. Universal Lambda Expressions (=>). Zero emojis.

namespace Backend.Features.Helpers.Infrastructure;

public sealed record PlusCodeArea(
    double SouthLatitude,
    double WestLongitude,
    double NorthLatitude,
    double EastLongitude,
    double CenterLatitude,
    double CenterLongitude,
    int CodeLength);

public static class OpenLocationCodeHelper
{
    public const string Alphabet = "23456789CFGHJMPQRVWX";
    public const char Separator = '+';
    public const int SeparatorPosition = 8;
    public const char PaddingCharacter = '0';
    public const int EncodingBase = 20;
    public const int PairCodeLength = 10;
    public const int GridColumns = 4;
    public const int GridRows = 5;
    public const int GridCodeLength = 5;
    public const int MaxDigitCount = PairCodeLength + GridCodeLength;
    public const double LatitudeMax = 90.0;
    public const double LongitudeMax = 180.0;
    public const double ShortenMaxDistanceDegrees = 0.3;
    public const double KatipunanReferenceLatitude = 8.5147;
    public const double KatipunanReferenceLongitude = 123.2842;
    public const int MaxLocationLabelLength = 255;

    private const long FinalLatPrecision = 25_000_000L; // 20^4 * 5^5 = 8000 * 3125
    private const long FinalLngPrecision = 8_192_000L;  // 20^4 * 4^5 = 8000 * 1024
    private const long MaxLatVal = 180L * FinalLatPrecision;
    private const long MaxLngVal = 360L * FinalLngPrecision;
    private const long PairZeroLatUnits = 500_000_000L; // 20 * 25_000_000
    private const long PairZeroLngUnits = 163_840_000L; // 20 * 8_192_000

    /// <summary>Encodes WGS-84 coordinates into a full Google Open Location Code (Plus Code).</summary>
    public static string Encode(double latitude, double longitude, int codeLength = 11)
    {
        if (!double.IsFinite(latitude) || !double.IsFinite(longitude))
        {
            throw new ArgumentOutOfRangeException(nameof(latitude), "Coordinates must be finite numbers.");
        }

        if (codeLength < 2 || (codeLength < PairCodeLength && codeLength % 2 == 1))
        {
            throw new ArgumentException($"Invalid Open Location Code length: {codeLength}.", nameof(codeLength));
        }

        int effectiveLength = Math.Min(codeLength, MaxDigitCount);
        (long latVal, long lngVal) = LocationToIntegers(latitude, longitude);
        return EncodeIntegers(latVal, lngVal, effectiveLength);
    }

    /// <summary>Decodes a full Open Location Code into its bounding box, center coordinates, and digit length.</summary>
    public static PlusCodeArea Decode(string code)
    {
        if (string.IsNullOrWhiteSpace(code))
        {
            throw new ArgumentException("Open Location Code cannot be empty.", nameof(code));
        }

        string normalized = code.Trim().ToUpperInvariant();
        if (!IsFull(normalized))
        {
            throw new ArgumentException($"Code is not a valid full Open Location Code: '{code}'.", nameof(code));
        }

        string clean = normalized
            .Replace("+", string.Empty)
            .Replace("0", string.Empty);

        int effectiveLength = Math.Min(clean.Length, MaxDigitCount);
        long latVal = 0;
        long lngVal = 0;
        long latUnit = PairZeroLatUnits;
        long lngUnit = PairZeroLngUnits;
        long latPrecisionUnits = PairZeroLatUnits;
        long lngPrecisionUnits = PairZeroLngUnits;

        int pairCount = Math.Min(effectiveLength, PairCodeLength) / 2;
        for (int pair = 0; pair < pairCount; pair++)
        {
            int latDigit = Alphabet.IndexOf(clean[pair * 2]);
            int lngDigit = Alphabet.IndexOf(clean[pair * 2 + 1]);
            latVal += latDigit * latUnit;
            lngVal += lngDigit * lngUnit;
            latPrecisionUnits = latUnit;
            lngPrecisionUnits = lngUnit;
            latUnit /= EncodingBase;
            lngUnit /= EncodingBase;
        }

        for (int i = PairCodeLength; i < effectiveLength; i++)
        {
            latPrecisionUnits /= GridRows;
            lngPrecisionUnits /= GridColumns;
            int digit = Alphabet.IndexOf(clean[i]);
            int row = digit / GridColumns;
            int col = digit % GridColumns;
            latVal += row * latPrecisionUnits;
            lngVal += col * lngPrecisionUnits;
        }

        double southLat = (double)latVal / FinalLatPrecision - LatitudeMax;
        double westLng = (double)lngVal / FinalLngPrecision - LongitudeMax;
        double northLat = (double)(latVal + latPrecisionUnits) / FinalLatPrecision - LatitudeMax;
        double eastLng = (double)(lngVal + lngPrecisionUnits) / FinalLngPrecision - LongitudeMax;
        double centerLat = Math.Min((southLat + northLat) / 2.0, LatitudeMax);
        double centerLng = Math.Min((westLng + eastLng) / 2.0, LongitudeMax);

        return new PlusCodeArea(southLat, westLng, northLat, eastLng, centerLat, centerLng, effectiveLength);
    }

    /// <summary>Strips the 4-character area prefix when within 0.3 degrees of the reference location.</summary>
    public static string Shorten(string fullCode, double referenceLatitude, double referenceLongitude)
    {
        if (string.IsNullOrWhiteSpace(fullCode))
        {
            throw new ArgumentException("Full Open Location Code cannot be empty.", nameof(fullCode));
        }

        string normalized = fullCode.Trim().ToUpperInvariant();
        if (!IsFull(normalized))
        {
            throw new ArgumentException($"Code is not a valid full Open Location Code: '{fullCode}'.", nameof(fullCode));
        }

        if (!double.IsFinite(referenceLatitude) || !double.IsFinite(referenceLongitude))
        {
            throw new ArgumentOutOfRangeException(nameof(referenceLatitude), "Reference coordinates must be finite numbers.");
        }

        if (normalized.Contains(PaddingCharacter))
        {
            return normalized;
        }

        PlusCodeArea area = Decode(normalized);
        double refLat = ClipLatitude(referenceLatitude);
        double refLng = NormalizeLongitude(referenceLongitude);
        double distance = Math.Max(Math.Abs(area.CenterLatitude - refLat), Math.Abs(area.CenterLongitude - refLng));

        return distance < ShortenMaxDistanceDegrees ? normalized[4..] : normalized;
    }

    /// <summary>Recovers the nearest full Open Location Code from a short code and reference coordinates.</summary>
    public static string RecoverNearest(string shortCode, double referenceLatitude, double referenceLongitude)
    {
        if (string.IsNullOrWhiteSpace(shortCode))
        {
            throw new ArgumentException("Open Location Code cannot be empty.", nameof(shortCode));
        }

        if (!double.IsFinite(referenceLatitude) || !double.IsFinite(referenceLongitude))
        {
            throw new ArgumentOutOfRangeException(nameof(referenceLatitude), "Reference coordinates must be finite numbers.");
        }

        string normalized = shortCode.Trim().ToUpperInvariant();
        if (IsFull(normalized))
        {
            return normalized;
        }

        if (!IsShort(normalized))
        {
            throw new ArgumentException($"Code is not a valid short Open Location Code: '{shortCode}'.", nameof(shortCode));
        }

        double refLat = ClipLatitude(referenceLatitude);
        double refLng = NormalizeLongitude(referenceLongitude);
        int paddingLength = SeparatorPosition - normalized.IndexOf(Separator);
        double resolution = Math.Pow(EncodingBase, 2 - (paddingLength / 2));
        double halfResolution = resolution / 2.0;

        string referencePrefix = Encode(refLat, refLng, PairCodeLength)[..paddingLength];
        PlusCodeArea area = Decode(referencePrefix + normalized);

        double lat = area.CenterLatitude;
        double lng = area.CenterLongitude;

        double latDiff = lat - refLat;
        if (latDiff > halfResolution && lat - resolution > -LatitudeMax)
        {
            lat -= resolution;
        }
        else if (latDiff < -halfResolution && lat + resolution < LatitudeMax)
        {
            lat += resolution;
        }

        double lngDiff = lng - refLng;
        if (lngDiff > halfResolution)
        {
            lng -= resolution;
        }
        else if (lngDiff < -halfResolution)
        {
            lng += resolution;
        }

        return Encode(lat, lng, area.CodeLength);
    }

    /// <summary>Validates whether a string is a syntactically valid Open Location Code (full or short).</summary>
    public static bool IsValid(string? code)
    {
        if (string.IsNullOrWhiteSpace(code))
        {
            return false;
        }

        string normalized = code.ToUpperInvariant();
        int sepIndex = normalized.IndexOf(Separator);
        if (sepIndex == -1 || sepIndex != normalized.LastIndexOf(Separator))
        {
            return false;
        }

        if (normalized.Length == 1 || sepIndex > SeparatorPosition || sepIndex % 2 == 1)
        {
            return false;
        }

        if (normalized.Length - sepIndex - 1 == 1)
        {
            return false;
        }

        int padIndex = normalized.IndexOf(PaddingCharacter);
        if (padIndex != -1)
        {
            if (sepIndex < SeparatorPosition || padIndex == 0 || padIndex % 2 == 1 || padIndex >= sepIndex)
            {
                return false;
            }

            if (normalized.Length > sepIndex + 1)
            {
                return false;
            }

            for (int i = padIndex; i < sepIndex; i++)
            {
                if (normalized[i] != PaddingCharacter)
                {
                    return false;
                }
            }
        }

        foreach (char c in normalized)
        {
            if (c != Separator && c != PaddingCharacter && !Alphabet.Contains(c))
            {
                return false;
            }
        }

        if (sepIndex == SeparatorPosition)
        {
            int firstLatDigit = Alphabet.IndexOf(normalized[0]);
            int firstLngDigit = Alphabet.IndexOf(normalized[1]);
            if (firstLatDigit < 0 || firstLatDigit >= 9 || firstLngDigit < 0 || firstLngDigit >= 18)
            {
                return false;
            }
        }

        return true;
    }

    public static bool IsShort(string? code) =>
        IsValid(code) && code!.IndexOf(Separator) < SeparatorPosition;

    public static bool IsFull(string? code) =>
        IsValid(code) && code!.IndexOf(Separator) == SeparatorPosition;

    /// <summary>Checks whether a Plus Code (or label beginning with a Plus Code) matches the given coordinates.</summary>
    public static bool MatchesCoordinates(string? codeOrLabel, double latitude, double longitude) =>
        MatchesCoordinates(codeOrLabel, latitude, longitude, latitude, longitude);

    /// <summary>Checks whether a Plus Code (or label beginning with a Plus Code) matches the given coordinates relative to a reference point.</summary>
    public static bool MatchesCoordinates(
        string? codeOrLabel,
        double latitude,
        double longitude,
        double referenceLatitude,
        double referenceLongitude)
    {
        if (!double.IsFinite(latitude) || !double.IsFinite(longitude) ||
            !double.IsFinite(referenceLatitude) || !double.IsFinite(referenceLongitude))
        {
            return false;
        }

        if (!TryExtractLeadingPlusCode(codeOrLabel, out string plusCode))
        {
            return false;
        }

        string fullCode = IsFull(plusCode)
            ? plusCode
            : RecoverNearest(plusCode, referenceLatitude, referenceLongitude);

        PlusCodeArea area = Decode(fullCode);
        return string.Equals(Encode(latitude, longitude, area.CodeLength), fullCode, StringComparison.Ordinal);
    }

    public static bool IsValidWgs84Coordinate(double latitude, double longitude) =>
        double.IsFinite(latitude) &&
        double.IsFinite(longitude) &&
        latitude is >= -LatitudeMax and <= LatitudeMax &&
        longitude is >= -LongitudeMax and <= LongitudeMax &&
        (Math.Abs(latitude) >= 0.0001 || Math.Abs(longitude) >= 0.0001);

    public static bool TryResolveCoordinates(
        double latitude,
        double longitude,
        string? locationLabel,
        out double resolvedLatitude,
        out double resolvedLongitude)
    {
        if (IsValidWgs84Coordinate(latitude, longitude))
        {
            resolvedLatitude = latitude;
            resolvedLongitude = longitude;
            return true;
        }

        if (TryExtractLeadingPlusCode(locationLabel, out string leadingCode))
        {
            string fullCode = IsFull(leadingCode)
                ? leadingCode
                : RecoverNearest(leadingCode, KatipunanReferenceLatitude, KatipunanReferenceLongitude);
            PlusCodeArea area = Decode(fullCode);
            if (IsValidWgs84Coordinate(area.CenterLatitude, area.CenterLongitude))
            {
                resolvedLatitude = area.CenterLatitude;
                resolvedLongitude = area.CenterLongitude;
                return true;
            }
        }

        resolvedLatitude = 0.0;
        resolvedLongitude = 0.0;
        return false;
    }

    /// <summary>Prepends the municipal Plus Code for the coordinates unless the label already starts with a matching Plus Code.</summary>
    public static string FormatWithPlusCode(double latitude, double longitude, string? barangayMunicipalityProvince)
    {
        double safeLat = double.IsFinite(latitude) ? latitude : KatipunanReferenceLatitude;
        double safeLng = double.IsFinite(longitude) ? longitude : KatipunanReferenceLongitude;
        string cleanedLabel = InputSanitizer.Sanitize(barangayMunicipalityProvince);

        if (MatchesCoordinates(cleanedLabel, safeLat, safeLng, KatipunanReferenceLatitude, KatipunanReferenceLongitude))
        {
            return TruncateLabel(cleanedLabel);
        }

        if (TryExtractLeadingPlusCode(cleanedLabel, out string mismatchedCode))
        {
            cleanedLabel = cleanedLabel[mismatchedCode.Length..].TrimStart(' ', ',', ';', '-');
        }

        string displayCode = Shorten(
            Encode(safeLat, safeLng, 11),
            KatipunanReferenceLatitude,
            KatipunanReferenceLongitude);

        string formatted = string.IsNullOrWhiteSpace(cleanedLabel)
            ? displayCode
            : $"{displayCode}, {cleanedLabel}";

        return TruncateLabel(formatted);
    }

    public static bool TryExtractLeadingPlusCode(string? text, out string plusCode)
    {
        plusCode = string.Empty;
        if (string.IsNullOrWhiteSpace(text))
        {
            return false;
        }

        string trimmed = text.Trim();
        int end = 0;
        while (end < trimmed.Length && !char.IsWhiteSpace(trimmed[end]) && trimmed[end] != ',' && trimmed[end] != ';')
        {
            end++;
        }

        if (end == 0)
        {
            return false;
        }

        string candidate = trimmed[..end].ToUpperInvariant();
        if (!IsValid(candidate))
        {
            return false;
        }

        plusCode = candidate;
        return true;
    }

    private static double ClipLatitude(double latitude) =>
        Math.Clamp(latitude, -LatitudeMax, LatitudeMax);

    private static double NormalizeLongitude(double longitude)
    {
        double normalized = ((longitude + LongitudeMax) % 360.0 + 360.0) % 360.0 - LongitudeMax;
        return normalized >= LongitudeMax ? -LongitudeMax : normalized;
    }

    private static (long LatVal, long LngVal) LocationToIntegers(double latitude, double longitude)
    {
        double lat = ClipLatitude(latitude);
        double lng = NormalizeLongitude(longitude);

        long latVal = (long)Math.Floor(lat * FinalLatPrecision) + (90L * FinalLatPrecision);
        if (latVal < 0)
        {
            latVal = 0;
        }
        else if (latVal >= MaxLatVal)
        {
            latVal = MaxLatVal - 1;
        }

        long lngVal = (long)Math.Floor(lng * FinalLngPrecision) + (180L * FinalLngPrecision);
        lngVal = ((lngVal % MaxLngVal) + MaxLngVal) % MaxLngVal;

        return (latVal, lngVal);
    }

    private static string EncodeIntegers(long latVal, long lngVal, int effectiveLength)
    {
        Span<char> digits = stackalloc char[MaxDigitCount];

        for (int i = MaxDigitCount - 1; i >= PairCodeLength; i--)
        {
            int latDigit = (int)(latVal % GridRows);
            int lngDigit = (int)(lngVal % GridColumns);
            digits[i] = Alphabet[latDigit * GridColumns + lngDigit];
            latVal /= GridRows;
            lngVal /= GridColumns;
        }

        for (int pair = (PairCodeLength / 2) - 1; pair >= 0; pair--)
        {
            digits[pair * 2 + 1] = Alphabet[(int)(lngVal % EncodingBase)];
            digits[pair * 2] = Alphabet[(int)(latVal % EncodingBase)];
            latVal /= EncodingBase;
            lngVal /= EncodingBase;
        }

        if (effectiveLength < SeparatorPosition)
        {
            Span<char> padded = stackalloc char[SeparatorPosition + 1];
            digits[..effectiveLength].CopyTo(padded);
            padded[effectiveLength..SeparatorPosition].Fill(PaddingCharacter);
            padded[SeparatorPosition] = Separator;
            return new string(padded);
        }

        Span<char> result = stackalloc char[effectiveLength + 1];
        digits[..SeparatorPosition].CopyTo(result);
        result[SeparatorPosition] = Separator;
        digits[SeparatorPosition..effectiveLength].CopyTo(result[(SeparatorPosition + 1)..]);
        return new string(result);
    }

    private static string TruncateLabel(string value) =>
        value.Length <= MaxLocationLabelLength ? value : value[..MaxLocationLabelLength].TrimEnd();
}

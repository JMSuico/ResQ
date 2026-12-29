// [Layer: Backend/Helpers/Infrastructure]
// Responsibility: Parses flexible nullable calendar date formats (ISO, slash, abbreviated/full month, compact YYYYMMDD, and ISO-8601 timestamps without timezone date shift) into UTC midnight DateTime? values.
// Strategy Pattern / Universal Lambda Expressions (=>). Zero emojis.

using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Backend.Features.Helpers.Infrastructure;

public sealed class FlexibleNullableDateTimeJsonConverter : JsonConverter<DateTime?>
{
    private const string InvalidFormatMessage = "Invalid dateOfBirth format. Use YYYY-MM-DD.";

    private static readonly string[] SupportedFormats =
    [
        "yyyy-MM-dd",
        "yyyy-M-d",
        "yyyy/MM/dd",
        "yyyy/M/d",
        "MM/dd/yyyy",
        "M/d/yyyy",
        "dd/MM/yyyy",
        "d/M/yyyy",
        "yyyyMMdd",
        "MMM d, yyyy",
        "MMMM d, yyyy",
        "MMM. d, yyyy",
        "d MMM yyyy",
        "d MMMM yyyy",
        "d MMM. yyyy"
    ];

    public override DateTime? Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options) =>
        reader.TokenType switch
        {
            JsonTokenType.Null => null,
            JsonTokenType.String => ParseFlexibleNullableDate(reader.GetString()),
            _ => throw new JsonException(InvalidFormatMessage)
        };

    public override void Write(Utf8JsonWriter writer, DateTime? value, JsonSerializerOptions options)
    {
        if (value.HasValue)
        {
            writer.WriteStringValue(value.Value);
        }
        else
        {
            writer.WriteNullValue();
        }
    }

    private static DateTime? ParseFlexibleNullableDate(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            return null;
        }

        string trimmed = raw.Trim();

        if (TryParseIsoTimestampCalendarDate(trimmed, out DateTime isoCalendarUtc))
        {
            return isoCalendarUtc;
        }

        if (DateTime.TryParseExact(
            trimmed,
            SupportedFormats,
            CultureInfo.InvariantCulture,
            DateTimeStyles.AllowWhiteSpaces,
            out DateTime parsed))
        {
            return ToUtcCalendarDate(parsed);
        }

        throw new JsonException(InvalidFormatMessage);
    }

    private static bool TryParseIsoTimestampCalendarDate(string trimmed, out DateTime utcDate)
    {
        utcDate = default;

        if (trimmed.Length < 11 || (trimmed[10] != 'T' && trimmed[10] != 't'))
        {
            return false;
        }

        if (!DateTime.TryParseExact(
                trimmed[..10],
                "yyyy-MM-dd",
                CultureInfo.InvariantCulture,
                DateTimeStyles.None,
                out DateTime datePart) ||
            !DateTimeOffset.TryParse(
                trimmed,
                CultureInfo.InvariantCulture,
                DateTimeStyles.RoundtripKind,
                out _))
        {
            return false;
        }

        utcDate = ToUtcCalendarDate(datePart);
        return true;
    }

    private static DateTime ToUtcCalendarDate(DateTime date) =>
        DateTime.SpecifyKind(new DateTime(date.Year, date.Month, date.Day), DateTimeKind.Utc);
}

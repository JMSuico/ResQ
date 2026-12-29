// [Layer: Backend/Helpers/Infrastructure]
// Responsibility: Defines ICaptureStorageStrategy with Supabase Storage object persistence and encrypted local disk fallback.
// Strategy Pattern (OCP), Universal Lambda Expressions (=>), Zero Emojis.

using System.Net;
using System.Net.Http.Headers;
using System.Text.RegularExpressions;

namespace Backend.Features.Helpers.Infrastructure;

public interface ICaptureStorageStrategy
{
    string StrategyKey { get; }
    bool IsConfigured { get; }
    Task<string?> SaveEncryptedAsync(string folderPath, string fileName, byte[] encryptedBytes, CancellationToken ct = default);
    Task<byte[]?> ReadEncryptedAsync(string storedPath, CancellationToken ct = default);
    Task<bool> ExistsAsync(string storedPath, CancellationToken ct = default);
    Task DeleteAsync(string storedPath, CancellationToken ct = default);
}

public sealed class LocalEncryptedCaptureStorageStrategy : ICaptureStorageStrategy
{
    public string StrategyKey => "local-encrypted-disk";
    public bool IsConfigured => true;

    public async Task<string?> SaveEncryptedAsync(string folderPath, string fileName, byte[] encryptedBytes, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(folderPath) ||
            string.IsNullOrWhiteSpace(fileName) ||
            encryptedBytes is null ||
            encryptedBytes.Length == 0 ||
            !IsSafeLocalFileName(fileName))
        {
            return null;
        }

        Directory.CreateDirectory(folderPath);
        string fullPath = Path.Combine(folderPath, fileName);
        await File.WriteAllBytesAsync(fullPath, encryptedBytes, ct);
        return fullPath;
    }

    public async Task<byte[]?> ReadEncryptedAsync(string storedPath, CancellationToken ct = default) =>
        string.IsNullOrWhiteSpace(storedPath) || !File.Exists(storedPath)
            ? null
            : await File.ReadAllBytesAsync(storedPath, ct);

    public Task<bool> ExistsAsync(string storedPath, CancellationToken ct = default) =>
        Task.FromResult(!string.IsNullOrWhiteSpace(storedPath) && File.Exists(storedPath));

    public Task DeleteAsync(string storedPath, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(storedPath))
        {
            return Task.CompletedTask;
        }

        try
        {
            if (File.Exists(storedPath))
            {
                File.Delete(storedPath);
            }
        }
        catch
        {
            // Best-effort local cleanup must never throw.
        }

        return Task.CompletedTask;
    }

    private static bool IsSafeLocalFileName(string fileName) =>
        !fileName.Contains('/') &&
        !fileName.Contains('\\') &&
        !fileName.Contains('\0') &&
        !fileName.Contains("..", StringComparison.Ordinal);
}

public sealed partial class SupabaseCaptureStorageStrategy : ICaptureStorageStrategy
{
    public const string UriSchemePrefix = "supabase://";
    public const string DefaultBucketName = "resqtrack-captures";

    private static readonly HttpClient SharedHttpClient = new()
    {
        Timeout = TimeSpan.FromSeconds(25)
    };

    private readonly string _supabaseUrl;
    private readonly string _serviceRoleKey;
    private readonly string _bucket;
    private readonly HttpClient _httpClient;

    public SupabaseCaptureStorageStrategy(
        string? supabaseUrl = null,
        string? serviceRoleKey = null,
        string? bucketName = null,
        HttpClient? httpClient = null)
    {
        _supabaseUrl = (supabaseUrl ?? Environment.GetEnvironmentVariable("SUPABASE_URL") ?? string.Empty)
            .Trim()
            .TrimEnd('/');
        _serviceRoleKey = (serviceRoleKey ?? Environment.GetEnvironmentVariable("SUPABASE_SERVICE_ROLE_KEY") ?? string.Empty)
            .Trim();

        string resolvedBucket = (bucketName ?? Environment.GetEnvironmentVariable("SUPABASE_STORAGE_BUCKET") ?? DefaultBucketName)
            .Trim()
            .Trim('/');
        _bucket = string.IsNullOrWhiteSpace(resolvedBucket) ? DefaultBucketName : resolvedBucket;
        _httpClient = httpClient ?? SharedHttpClient;
    }

    public string StrategyKey => "supabase-storage";
    public string BucketName => _bucket;
    public bool IsConfigured =>
        !string.IsNullOrWhiteSpace(_supabaseUrl) &&
        !string.IsNullOrWhiteSpace(_serviceRoleKey);

    public async Task<string?> SaveEncryptedAsync(string folderPath, string fileName, byte[] encryptedBytes, CancellationToken ct = default)
    {
        if (!IsConfigured ||
            encryptedBytes is null ||
            encryptedBytes.Length == 0 ||
            !TryBuildObjectKey(folderPath, fileName, out string objectKey))
        {
            return null;
        }

        string candidateUri = $"{UriSchemePrefix}{_bucket}/{objectKey}";
        if (!TryParseSupabaseCaptureUri(candidateUri, out string validatedBucket, out string validatedKey))
        {
            return null;
        }

        try
        {
            string endpoint = BuildObjectEndpoint(validatedBucket, validatedKey);
            using HttpRequestMessage request = CreateAuthorizedRequest(HttpMethod.Post, endpoint);
            request.Headers.Add("x-upsert", "true");

            var content = new ByteArrayContent(encryptedBytes);
            content.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
            request.Content = content;

            using HttpResponseMessage response = await _httpClient.SendAsync(request, ct);
            if (response.IsSuccessStatusCode)
            {
                return candidateUri;
            }

            Console.Error.WriteLine(
                $"[SupabaseCaptureStorageStrategy] Upload failed: status={(int)response.StatusCode} ({response.ReasonPhrase ?? response.StatusCode.ToString()}), bucket={validatedBucket}, key={validatedKey}");
            return null;
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            Console.Error.WriteLine(
                $"[SupabaseCaptureStorageStrategy] Upload exception: type={ex.GetType().Name}, bucket={validatedBucket}, key={validatedKey}, reason={SanitizeLogReason(ex.Message)}");
            return null;
        }
    }

    public async Task<byte[]?> ReadEncryptedAsync(string storedPath, CancellationToken ct = default)
    {
        if (!IsConfigured || !TryParseSupabaseCaptureUri(storedPath, out string bucket, out string objectKey))
        {
            return null;
        }

        try
        {
            string endpoint = BuildObjectEndpoint(bucket, objectKey);
            using HttpRequestMessage request = CreateAuthorizedRequest(HttpMethod.Get, endpoint);
            using HttpResponseMessage response = await _httpClient.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
            if (response.StatusCode != HttpStatusCode.OK)
            {
                return null;
            }

            return await response.Content.ReadAsByteArrayAsync(ct);
        }
        catch (Exception) when (!ct.IsCancellationRequested)
        {
            return null;
        }
    }

    public async Task<bool> ExistsAsync(string storedPath, CancellationToken ct = default)
    {
        if (!IsConfigured || !TryParseSupabaseCaptureUri(storedPath, out string bucket, out string objectKey))
        {
            return false;
        }

        try
        {
            string endpoint = BuildObjectEndpoint(bucket, objectKey);
            using HttpRequestMessage headRequest = CreateAuthorizedRequest(HttpMethod.Head, endpoint);
            using HttpResponseMessage headResponse = await _httpClient.SendAsync(headRequest, HttpCompletionOption.ResponseHeadersRead, ct);
            if (headResponse.IsSuccessStatusCode)
            {
                return true;
            }

            if (headResponse.StatusCode != HttpStatusCode.MethodNotAllowed)
            {
                return false;
            }

            using HttpRequestMessage rangeRequest = CreateAuthorizedRequest(HttpMethod.Get, endpoint);
            rangeRequest.Headers.Range = new RangeHeaderValue(0, 0);
            using HttpResponseMessage rangeResponse = await _httpClient.SendAsync(rangeRequest, HttpCompletionOption.ResponseHeadersRead, ct);
            return rangeResponse.IsSuccessStatusCode;
        }
        catch (Exception) when (!ct.IsCancellationRequested)
        {
            return false;
        }
    }

    public async Task DeleteAsync(string storedPath, CancellationToken ct = default)
    {
        if (!IsConfigured || !TryParseSupabaseCaptureUri(storedPath, out string bucket, out string objectKey))
        {
            return;
        }

        try
        {
            string endpoint = BuildObjectEndpoint(bucket, objectKey);
            using HttpRequestMessage request = CreateAuthorizedRequest(HttpMethod.Delete, endpoint);
            using HttpResponseMessage _ = await _httpClient.SendAsync(request, ct);
        }
        catch
        {
            // Best-effort remote deletion must never throw.
        }
    }

    public static bool IsSupabaseCaptureUri(string? path) =>
        TryParseSupabaseCaptureUri(path, out _, out _);

    public static bool TryParseSupabaseCaptureUri(string? path, out string bucket, out string objectKey)
    {
        bucket = string.Empty;
        objectKey = string.Empty;

        if (string.IsNullOrWhiteSpace(path) ||
            !path.StartsWith(UriSchemePrefix, StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        string remainder = path[UriSchemePrefix.Length..];
        if (string.IsNullOrWhiteSpace(remainder) ||
            remainder.StartsWith('/') ||
            remainder.EndsWith('/') ||
            remainder.Contains('\\') ||
            remainder.Contains('\0') ||
            remainder.Contains('?') ||
            remainder.Contains('#') ||
            remainder.Contains('%') ||
            remainder.Any(char.IsWhiteSpace))
        {
            return false;
        }

        string[] segments = remainder.Split('/');
        if (segments.Length < 2)
        {
            return false;
        }

        string candidateBucket = segments[0];
        if (!ValidBucketRegex().IsMatch(candidateBucket) ||
            candidateBucket.Contains("..", StringComparison.Ordinal))
        {
            return false;
        }

        for (int i = 1; i < segments.Length; i++)
        {
            string segment = segments[i];
            if (string.IsNullOrEmpty(segment) ||
                segment == "." ||
                segment == ".." ||
                segment.Contains("..", StringComparison.Ordinal) ||
                segment.Contains(':'))
            {
                return false;
            }
        }

        bucket = candidateBucket;
        objectKey = string.Join('/', segments[1..]);
        return true;
    }

    public static string NormalizeSubfolder(string? folderPath)
    {
        if (string.IsNullOrWhiteSpace(folderPath))
        {
            return "uploads";
        }

        string[] segments = folderPath
            .Replace('\\', '/')
            .Trim()
            .Trim('/')
            .Split('/', StringSplitOptions.RemoveEmptyEntries);

        if (segments.Length >= 2 &&
            segments[^2].Equals("reports", StringComparison.OrdinalIgnoreCase) &&
            segments[^1].Equals("evidences", StringComparison.OrdinalIgnoreCase))
        {
            return "reports/evidences";
        }

        if (segments.Length >= 1)
        {
            if (segments[^1].Equals("evidences", StringComparison.OrdinalIgnoreCase))
            {
                return "reports/evidences";
            }

            if (segments[^1].Equals("reports", StringComparison.OrdinalIgnoreCase))
            {
                return "reports";
            }

            if (segments[^1].Equals("captures", StringComparison.OrdinalIgnoreCase))
            {
                return "captures";
            }
        }

        return "uploads";
    }

    private static bool TryBuildObjectKey(string? folderPath, string? fileName, out string objectKey)
    {
        objectKey = string.Empty;
        if (string.IsNullOrWhiteSpace(fileName))
        {
            return false;
        }

        string cleanFileName = fileName.Trim();
        if (cleanFileName.StartsWith('/') ||
            cleanFileName.StartsWith('.') ||
            cleanFileName.Contains('/') ||
            cleanFileName.Contains('\\') ||
            cleanFileName.Contains('\0') ||
            cleanFileName.Contains('?') ||
            cleanFileName.Contains('#') ||
            cleanFileName.Contains('%') ||
            cleanFileName.Contains("..", StringComparison.Ordinal) ||
            cleanFileName.Any(char.IsWhiteSpace))
        {
            return false;
        }

        string subfolder = NormalizeSubfolder(folderPath);
        objectKey = $"{subfolder}/{cleanFileName}";
        return true;
    }

    private string BuildObjectEndpoint(string bucket, string objectKey)
    {
        string encodedKey = string.Join('/', objectKey.Split('/').Select(Uri.EscapeDataString));
        return $"{_supabaseUrl}/storage/v1/object/{Uri.EscapeDataString(bucket)}/{encodedKey}";
    }

    private HttpRequestMessage CreateAuthorizedRequest(HttpMethod method, string endpoint)
    {
        var request = new HttpRequestMessage(method, endpoint);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _serviceRoleKey);
        request.Headers.Add("apikey", _serviceRoleKey);
        return request;
    }

    private string SanitizeLogReason(string? rawReason) =>
        string.IsNullOrWhiteSpace(rawReason)
            ? "UnknownError"
            : (string.IsNullOrEmpty(_serviceRoleKey)
                ? rawReason
                : rawReason.Replace(_serviceRoleKey, "[REDACTED]", StringComparison.Ordinal))
                .Replace('\r', ' ')
                .Replace('\n', ' ')
                .Trim() is var cleaned && cleaned.Length > 160
                ? cleaned[..160]
                : cleaned;

    [GeneratedRegex("^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$")]
    private static partial Regex ValidBucketRegex();
}

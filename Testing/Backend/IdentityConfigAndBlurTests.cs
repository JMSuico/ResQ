// [Layer: Testing/Backend]
// Responsibility: Unit tests for cross-directory local config discovery, Development FallbackModel parity, and IdentityAiService BlurVariance pre-flight telemetry handling.
// Invariant: C# .NET 10, xUnit 2.9.3, universal expression-bodied arrow lambdas (=>), zero real API keys, zero emojis.

using System.Security.Cryptography;
using System.Text.Json;
using Backend.Features.Api.DTOs;
using Backend.Features.Services.Implementations;
using Backend.Features.Services.Interfaces;
using Backend.Features.Services.Verification;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using RuntimePortabilityHelper = Backend.Features.Helpers.Infrastructure.RuntimePortabilityHelper;

namespace Backend.Tests;

public class IdentityConfigAndBlurTests
{
    private const string TestApiKeyPlaceholder = "test-anthropic-key-placeholder";

    [Fact]
    public void AddOptionalLocalConfigFiles_DiscoversRepoBackendLocalConfigFromNestedBaseDirectory()
    {
        string tempRoot = CreateTempDirectory();
        try
        {
            string backendDir = Path.Combine(tempRoot, "Project system ENGINE", "Backend");
            string localConfigDir = Path.Combine(backendDir, "LocalConfig");
            string nestedBinDir = Path.Combine(backendDir, "bin", "Release", "net10.0");
            Directory.CreateDirectory(localConfigDir);
            Directory.CreateDirectory(nestedBinDir);

            string localConfigFile = Path.Combine(localConfigDir, "appsettings.Local.json");
            File.WriteAllText(
                localConfigFile,
                JsonSerializer.Serialize(new
                {
                    Claude = new
                    {
                        ApiKey = "test-local-config-discovery-key",
                        Model = "claude-sonnet-4-6"
                    }
                }));

            // Also verify a directory named appsettings.Local.json is safely ignored
            Directory.CreateDirectory(Path.Combine(nestedBinDir, "appsettings.Local.json"));

            IConfigurationRoot configFromPlainBuilder = new ConfigurationBuilder()
                .AddInMemoryCollection(new Dictionary<string, string?>
                {
                    ["Claude:ApiKey"] = "REPLACE_WITH_YOUR_ANTHROPIC_API_KEY"
                })
                .Tap(b => RuntimePortabilityHelper.AddOptionalLocalConfigFiles(
                    b,
                    Path.Combine(tempRoot, "non-existent-start-dir"),
                    nestedBinDir))
                .Build();

            Assert.Equal("test-local-config-discovery-key", configFromPlainBuilder["Claude:ApiKey"]);

            // Simulate WebApplication.CreateBuilder SetBasePath(ContentRootPath) scoping FileProvider
            IConfigurationRoot configFromRepoRoot = new ConfigurationBuilder()
                .SetBasePath(tempRoot)
                .Tap(b => RuntimePortabilityHelper.AddOptionalLocalConfigFiles(b, tempRoot))
                .Build();

            Assert.Equal("test-local-config-discovery-key", configFromRepoRoot["Claude:ApiKey"]);
        }
        finally
        {
            SafeDeleteDirectory(tempRoot);
        }
    }

    [Fact]
    public void AddOptionalLocalConfigFiles_DeduplicatesPathsAndPrefersLocalConfigOverride()
    {
        string tempRoot = CreateTempDirectory();
        try
        {
            string localConfigDir = Path.Combine(tempRoot, "LocalConfig");
            string deepStart = Path.Combine(tempRoot, "a", "b", "c");
            Directory.CreateDirectory(localConfigDir);
            Directory.CreateDirectory(deepStart);

            File.WriteAllText(
                Path.Combine(tempRoot, "appsettings.Local.json"),
                JsonSerializer.Serialize(new
                {
                    Claude = new { ApiKey = "base-local-key" },
                    Roboflow = new { ApiKey = "base-roboflow-key" }
                }));

            File.WriteAllText(
                Path.Combine(localConfigDir, "appsettings.Local.json"),
                JsonSerializer.Serialize(new
                {
                    Claude = new { ApiKey = "override-localconfig-key" }
                }));

            var builder = new ConfigurationBuilder();
            RuntimePortabilityHelper.AddOptionalLocalConfigFiles(
                builder,
                deepStart,
                Path.Combine(tempRoot, "a"),
                tempRoot);

            IConfigurationRoot config = builder.Build();
            Assert.Equal("override-localconfig-key", config["Claude:ApiKey"]);
            Assert.Equal("base-roboflow-key", config["Roboflow:ApiKey"]);
            Assert.Equal(2, builder.Sources.Count);
        }
        finally
        {
            SafeDeleteDirectory(tempRoot);
        }
    }

    [Fact]
    public void AppsettingsDevelopment_UsesValidHaikuFallbackModelAndKeepsPlaceholderApiKey()
    {
        string? repoRoot = FindRepoRoot(AppContext.BaseDirectory) ?? FindRepoRoot(Directory.GetCurrentDirectory());
        Assert.NotNull(repoRoot);

        string devSettingsPath = Path.Combine(repoRoot!, "Project system ENGINE", "Backend", "appsettings.Development.json");
        Assert.True(File.Exists(devSettingsPath));

        using JsonDocument doc = JsonDocument.Parse(File.ReadAllText(devSettingsPath));
        JsonElement claude = doc.RootElement.GetProperty("Claude");
        Assert.Equal("claude-haiku-4-5-20251001", claude.GetProperty("FallbackModel").GetString());
        Assert.Equal("REPLACE_WITH_YOUR_ANTHROPIC_API_KEY", claude.GetProperty("ApiKey").GetString());
    }

    [Fact]
    public async Task AnalyzeFacialGeometryAsync_OmittedOrZeroBlurVarianceWithValidLiveFrame_DoesNotFailLowBlurVariance()
    {
        var claudeStub = CreateLiveMatchClaudeStub();
        var service = CreateIdentityAiService(claudeStub);

        byte[] frontId = CreateTexturedBytes(1024, seed: 11);
        byte[] center = CreateTexturedBytes(2048, seed: 22);
        byte[] right = CreateTexturedBytes(2048, seed: 33);
        byte[] left = CreateTexturedBytes(2048, seed: 44);
        byte[] blink = CreateTexturedBytes(2048, seed: 55);

        // Case 1: BlurVariance omitted (null) and absent from GeometricSignatureJson
        var omittedResult = await service.AnalyzeFacialGeometryAsync(new FacialGeometryAnalysisRequestDto
        {
            FrontIdDataUrl = ToJpegDataUrl(frontId),
            CenterFrameDataUrl = ToJpegDataUrl(center),
            RightFrameDataUrl = ToJpegDataUrl(right),
            LeftFrameDataUrl = ToJpegDataUrl(left),
            BlinkFrameDataUrl = ToJpegDataUrl(blink),
            BlurVariance = null,
            GeometricSignatureJson = JsonSerializer.Serialize(new { strategy = "ClaudeVisionFacialBiometricStrategy" })
        });

        Assert.NotEqual("LIVENESS_SPOOF_REJECTED", omittedResult.ErrorCode);
        Assert.True(omittedResult.IsLiveHuman);
        Assert.True(omittedResult.IsFaceMatchedToId);

        // Case 2: Frontend unmeasured BlurVariance=0 in both DTO and GeometricSignatureJson
        var zeroResult = await service.AnalyzeFacialGeometryAsync(new FacialGeometryAnalysisRequestDto
        {
            FrontIdDataUrl = ToJpegDataUrl(frontId),
            CenterFrameDataUrl = ToJpegDataUrl(center),
            RightFrameDataUrl = ToJpegDataUrl(right),
            LeftFrameDataUrl = ToJpegDataUrl(left),
            BlinkFrameDataUrl = ToJpegDataUrl(blink),
            BlurVariance = 0,
            GeometricSignatureJson = JsonSerializer.Serialize(new { blurVariance = 0 })
        });

        Assert.NotEqual("LIVENESS_SPOOF_REJECTED", zeroResult.ErrorCode);
        Assert.True(zeroResult.IsLiveHuman);
        Assert.True(zeroResult.IsFaceMatchedToId);
        Assert.Equal(2, claudeStub.CallCount);
    }

    [Fact]
    public async Task AnalyzeFacialGeometryAsync_ExplicitLowBlurVariance_StillRejectsBeforeCallingClaude()
    {
        var claudeStub = CreateLiveMatchClaudeStub();
        var service = CreateIdentityAiService(claudeStub);

        byte[] frontId = CreateTexturedBytes(1024, seed: 11);
        byte[] center = CreateTexturedBytes(2048, seed: 22);
        byte[] right = CreateTexturedBytes(2048, seed: 33);
        byte[] left = CreateTexturedBytes(2048, seed: 44);
        byte[] blink = CreateTexturedBytes(2048, seed: 55);

        var dtoLowBlur = await service.AnalyzeFacialGeometryAsync(new FacialGeometryAnalysisRequestDto
        {
            FrontIdDataUrl = ToJpegDataUrl(frontId),
            CenterFrameDataUrl = ToJpegDataUrl(center),
            RightFrameDataUrl = ToJpegDataUrl(right),
            LeftFrameDataUrl = ToJpegDataUrl(left),
            BlinkFrameDataUrl = ToJpegDataUrl(blink),
            BlurVariance = 42
        });

        Assert.False(dtoLowBlur.IsLiveHuman);
        Assert.False(dtoLowBlur.IsFaceMatchedToId);
        Assert.Equal("LIVENESS_SPOOF_REJECTED", dtoLowBlur.ErrorCode);

        var jsonLowBlur = await service.AnalyzeFacialGeometryAsync(new FacialGeometryAnalysisRequestDto
        {
            FrontIdDataUrl = ToJpegDataUrl(frontId),
            CenterFrameDataUrl = ToJpegDataUrl(center),
            RightFrameDataUrl = ToJpegDataUrl(right),
            LeftFrameDataUrl = ToJpegDataUrl(left),
            BlinkFrameDataUrl = ToJpegDataUrl(blink),
            BlurVariance = null,
            GeometricSignatureJson = JsonSerializer.Serialize(new { blurVariance = 38 })
        });

        Assert.False(jsonLowBlur.IsLiveHuman);
        Assert.False(jsonLowBlur.IsFaceMatchedToId);
        Assert.Equal("LIVENESS_SPOOF_REJECTED", jsonLowBlur.ErrorCode);
        Assert.Equal(0, claudeStub.CallCount);
    }

    [Fact]
    public async Task AnalyzeFacialGeometryAsync_UniformBlankLargeFrameWithOmittedBlur_StillRejectsLowTexture()
    {
        var claudeStub = CreateLiveMatchClaudeStub();
        var service = CreateIdentityAiService(claudeStub);

        byte[] blankFrame = new byte[1024];
        byte[] frontId = CreateTexturedBytes(1024, seed: 11);
        byte[] right = CreateTexturedBytes(2048, seed: 33);
        byte[] left = CreateTexturedBytes(2048, seed: 44);
        byte[] blink = CreateTexturedBytes(2048, seed: 55);

        Assert.True(IdentityAiService.ComputeMinimumValidLiveTextureVariance(blankFrame) < 80);

        var blankResult = await service.AnalyzeFacialGeometryAsync(new FacialGeometryAnalysisRequestDto
        {
            FrontIdDataUrl = ToJpegDataUrl(frontId),
            CenterFrameDataUrl = ToJpegDataUrl(blankFrame),
            RightFrameDataUrl = ToJpegDataUrl(right),
            LeftFrameDataUrl = ToJpegDataUrl(left),
            BlinkFrameDataUrl = ToJpegDataUrl(blink),
            BlurVariance = null
        });

        Assert.False(blankResult.IsLiveHuman);
        Assert.Equal("LIVENESS_SPOOF_REJECTED", blankResult.ErrorCode);
        Assert.Equal(0, claudeStub.CallCount);
    }

    private static IdentityAiService CreateIdentityAiService(StubClaudeClient claudeClient)
    {
        IConfiguration config = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Claude:ApiKey"] = TestApiKeyPlaceholder,
                ["Claude:Model"] = "claude-sonnet-4-6",
                ["Claude:FallbackModel"] = "claude-haiku-4-5-20251001"
            })
            .Build();

        return new IdentityAiService(
            new StubHttpClientFactory(),
            config,
            NullLogger<IdentityAiService>.Instance,
            claudeClient,
            new HmacVerificationTokenCacheStrategy(Options.Create(new VerificationTokenOptions())));
    }

    private static StubClaudeClient CreateLiveMatchClaudeStub() =>
        new(() => new ClaudeMessageAttemptResult(
            Success: true,
            RawText: JsonSerializer.Serialize(new
            {
                isLiveHuman = true,
                faceToIdSimilarity = 0.93,
                verdict = "LIVE_FACE_ID_MATCHED",
                spoofIndicators = Array.Empty<string>(),
                reason = "Live human facial frame matches Front Government ID portrait.",
                confidence = 0.95
            }),
            ModelUsed: "claude-sonnet-4-6",
            ErrorCode: null,
            ErrorMessage: null,
            HttpStatusCode: 200,
            UsedFallbackModel: false));

    private static byte[] CreateTexturedBytes(int length, byte seed)
    {
        byte[] data = new byte[length];
        data[0] = 0xFF;
        data[1] = 0xD8;
        data[2] = 0xFF;
        data[3] = 0xE0;

        byte[] block = [seed];
        int offset = 4;
        while (offset < length)
        {
            block = SHA256.HashData(block);
            int copyLen = Math.Min(block.Length, length - offset);
            Buffer.BlockCopy(block, 0, data, offset, copyLen);
            offset += copyLen;
        }

        return data;
    }

    private static string ToJpegDataUrl(byte[] bytes) =>
        $"data:image/jpeg;base64,{Convert.ToBase64String(bytes)}";

    private static string CreateTempDirectory()
    {
        string path = Path.Combine(Path.GetTempPath(), $"resqtrack-config-tests-{Guid.NewGuid():N}");
        Directory.CreateDirectory(path);
        return path;
    }

    private static void SafeDeleteDirectory(string path)
    {
        try
        {
            if (Directory.Exists(path))
            {
                Directory.Delete(path, recursive: true);
            }
        }
        catch
        {
            // Ignore transient file lock cleanup issues in temp folder.
        }
    }

    private static string? FindRepoRoot(string startPath)
    {
        string? current = Path.TrimEndingDirectorySeparator(Path.GetFullPath(startPath));
        for (int i = 0; i < 10 && !string.IsNullOrEmpty(current); i++)
        {
            if (File.Exists(Path.Combine(current, "Project system ENGINE", "Backend", "appsettings.Development.json")))
            {
                return current;
            }
            current = Directory.GetParent(current)?.FullName;
        }
        return null;
    }

    private sealed class StubHttpClientFactory : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new();
    }

    private sealed class StubClaudeClient(Func<ClaudeMessageAttemptResult> responder) : IClaudeMessagesClient
    {
        public int CallCount { get; private set; }
        public bool IsConfigured => true;
        public string PrimaryModel => "claude-sonnet-4-6";
        public string FallbackModel => "claude-haiku-4-5-20251001";

        public Task<ClaudeMessageAttemptResult> SendMessagesAsync(
            IReadOnlyDictionary<string, object> payloadWithoutModel,
            CancellationToken ct = default,
            string? modelOverride = null)
        {
            CallCount++;
            return Task.FromResult(responder());
        }
    }
}

internal static class ConfigurationBuilderTestExtensions
{
    internal static IConfigurationBuilder Tap(this IConfigurationBuilder builder, Action<IConfigurationBuilder> action)
    {
        action(builder);
        return builder;
    }
}

// [Layer: Backend/Data/Models]
// Responsibility: Stores Expo/FCM/APNs push device tokens bound to authenticated mobile users.
// DO NOT store raw session tokens or secrets in this table.

using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace Backend.Features.Data.Models;

public class UserDeviceToken
{
    [Key]
    public Guid Id { get; set; } = Guid.NewGuid();

    public Guid UserId { get; set; }

    [ForeignKey(nameof(UserId))]
    public User? User { get; set; }

    [Required, MaxLength(512)]
    public string PushToken { get; set; } = string.Empty;

    [Required, MaxLength(16)]
    public string Platform { get; set; } = "android";

    [MaxLength(32)]
    public string AppVersion { get; set; } = string.Empty;

    public bool IsActive { get; set; } = true;

    public DateTime RegisteredAtUtc { get; set; } = DateTime.UtcNow;

    public DateTime LastSeenAtUtc { get; set; } = DateTime.UtcNow;
}

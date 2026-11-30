namespace StewardsApi;

public class DatabaseConnectionSettings
{
    public string Environment { get; set; } = string.Empty;
    public string ConnectionString { get; set; } = string.Empty;
}

/// <summary>VAPID keys for Web Push. The public key is sent to clients via /api/config.</summary>
public class VapidSettings
{
    public string PublicKey { get; set; } = string.Empty;
    public string PrivateKey { get; set; } = string.Empty;
}

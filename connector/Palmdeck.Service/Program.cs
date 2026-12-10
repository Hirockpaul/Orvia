using Palmdeck.Service;

var builder = Host.CreateApplicationBuilder(args);
// Becomes a real Windows Service when started by the Service Control Manager; a normal console app anywhere else.
builder.Services.AddWindowsService(o => o.ServiceName = "PalmdeckConnector");
builder.Services.AddHostedService<Worker>();
await builder.Build().RunAsync();

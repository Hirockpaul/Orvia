using Orvia.Service;

var builder = Host.CreateApplicationBuilder(args);
// Becomes a real Windows Service when started by the Service Control Manager; a normal console app anywhere else.
builder.Services.AddWindowsService(o => o.ServiceName = "OrviaConnector");
builder.Services.AddHostedService<Worker>();
await builder.Build().RunAsync();

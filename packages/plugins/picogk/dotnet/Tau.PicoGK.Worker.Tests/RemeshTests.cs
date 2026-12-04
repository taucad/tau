using Xunit;
using System.Text.Json;
using PicoGK;

namespace Tau.PicoGK.Worker.Tests;

// PG-14: an export after a Balanced view meshes the view's kept scene again instead of running the model.
public sealed partial class WorkerTests
{
    // Shared Voxels (a copy keeps its source's grid revision), a mesh made from Voxels, a material, a placed
    // group and an object shown then removed: every way a scene's prototypes can be shared or dropped.
    private const string RemeshScene = """
        using PicoGK;
        using System.Numerics;
        Library.Go(.5f, () =>
        {
            var sphere = Voxels.voxSphere(Library.oLibrary(), Vector3.Zero, 8f);
            var copy = new Voxels(sphere);
            var small = Voxels.voxSphere(Library.oLibrary(), new Vector3(20, 0, 0), 5f);
            var mesh = new Mesh(small);
            var gone = Voxels.voxSphere(Library.oLibrary(), new Vector3(0, 20, 0), 3f);
            Library.oViewer().Add(sphere, 0);
            Library.oViewer().Add(gone, 4);
            Library.oViewer().Add(copy, 1);
            Library.oViewer().Add(small, 2);
            Library.oViewer().Add(mesh, 3);
            Library.oViewer().Remove(gone);
            Library.oViewer().SetGroupMaterial(1, new ColorFloat("FF0000"), .5f, .2f);
            Library.oViewer().SetGroupMatrix(2, Matrix4x4.CreateTranslation(0, 0, 5));
        });
        """;

    private static readonly string[] SceneFields = ["byteLength", "sha256", "prototypes", "occurrences", "voxelSize", "meshing"];

    /// <summary>Runs one worker request loop over the frames and returns each response, in order.</summary>
    private List<JsonElement> Frames(params object[] requests)
    {
        var input = string.Concat(requests.Select((request, index) =>
            JsonSerializer.Serialize(request, new JsonSerializerOptions(JsonSerializerDefaults.Web)) + "\n"));
        var output = new StringWriter();
        Assert.Equal(0, Program.Run(["--workspace", root, "--artifacts", Path.Combine(root, "artifacts"), "--parent-pid", Environment.ProcessId.ToString()],
            new StringReader(input), output, new StringWriter()));
        return output.ToString().TrimEnd('\n').Split('\n').Skip(1).Select(line => JsonDocument.Parse(line).RootElement.Clone()).ToList();
    }

    private static object BuildRequest(string id, object? meshing = null) => new
    {
        protocolVersion = 8,
        requestId = id,
        method = "build",
        @params = meshing is null ? (object)new { entryPath = "main.cs", parameters = new { } } : new { entryPath = "main.cs", parameters = new { }, meshing },
    };

    private static object RemeshRequest(string id, object parameters) => new { protocolVersion = 8, requestId = id, method = "remesh", @params = parameters };

    private static string Scene(JsonElement response)
    {
        var result = response.GetProperty("result");
        return string.Join("\n", SceneFields.Select(field => result.TryGetProperty(field, out var value) ? $"{field}={value.GetRawText()}" : $"{field}="));
    }

    private static string ErrorCode(JsonElement response) =>
        response.GetProperty("error").GetProperty("issues")[0].GetProperty("code").GetString()!;

    [Fact]
    public void RemeshingAKeptSceneDeliversWhatABuildAtThatMeshingDelivers()
    {
        Write("main.cs", RemeshScene);
        var fresh = Frames(BuildRequest("uniform"), BuildRequest("half", new { adaptivity = .5, relax = false }));
        var refused = Frames(
            RemeshRequest("none", new { sceneToken = Placeholder }),
            BuildRequest("view", new { adaptivity = .25, relax = false }),
            RemeshRequest("empty", new { sceneToken = "" }),
            RemeshRequest("number", new { sceneToken = 1 }),
            RemeshRequest("missing", new { }),
            RemeshRequest("other", new { sceneToken = Placeholder }));

        // Nothing is kept before a build, and a malformed or unknown token is refused.
        Assert.Matches("^[0-9a-f]{32}$", refused[1].GetProperty("result").GetProperty("sceneToken").GetString()!);
        foreach (var response in refused.Where((_, index) => index != 1)) Assert.Equal("CS_TAU_SCENE_RELEASED", ErrorCode(response));

        var exact = RemeshInOneLoop();
        Assert.Equal(Scene(fresh[0]), Scene(exact.Uniform));
        Assert.Equal(Scene(fresh[1]), Scene(exact.Half));
        Assert.NotEqual(Scene(fresh[0]), Scene(exact.View));
        // The remesh ran no model and names the scene it meshed.
        var timings = exact.Uniform.GetProperty("result").GetProperty("timings");
        Assert.Equal(0, timings.GetProperty("entryPointInvoke").GetDouble());
        Assert.Equal(0, timings.GetProperty("libraryInitialize").GetDouble());
        Assert.Equal(exact.View.GetProperty("result").GetProperty("sceneToken").GetString(),
            exact.Uniform.GetProperty("result").GetProperty("sceneToken").GetString());
    }

    private const string Placeholder = "0123456789abcdef0123456789abcdef";

    /// <summary>
    /// A view, then two remeshes naming its token, in one request loop. The token is only known after the view,
    /// so the loop reads its frames from a reader that writes each remesh once the view's response is out.
    /// </summary>
    private (JsonElement View, JsonElement Uniform, JsonElement Half) RemeshInOneLoop()
    {
        var options = new JsonSerializerOptions(JsonSerializerDefaults.Web);
        using var output = new StringWriter();
        using var input = new ReplyingReader(
            JsonSerializer.Serialize(BuildRequest("view", new { adaptivity = .25, relax = false }), options),
            output,
            token =>
            [
                JsonSerializer.Serialize(RemeshRequest("uniform", new { sceneToken = token }), options),
                JsonSerializer.Serialize(RemeshRequest("half", new { sceneToken = token, meshing = new { adaptivity = .5, relax = false } }), options),
                // The next build releases the scene before it starts.
                JsonSerializer.Serialize(BuildRequest("next"), options),
                JsonSerializer.Serialize(RemeshRequest("stale", new { sceneToken = token }), options),
            ]);
        Assert.Equal(0, Program.Run(["--workspace", root, "--artifacts", Path.Combine(root, "artifacts"), "--parent-pid", Environment.ProcessId.ToString()],
            input, output, new StringWriter()));
        var responses = output.ToString().TrimEnd('\n').Split('\n').Skip(1).Select(line => JsonDocument.Parse(line).RootElement.Clone()).ToList();
        Assert.NotEqual(responses[0].GetProperty("result").GetProperty("sceneToken").GetString(),
            responses[3].GetProperty("result").GetProperty("sceneToken").GetString());
        Assert.Equal("CS_TAU_SCENE_RELEASED", ErrorCode(responses[4]));
        return (responses[0], responses[1], responses[2]);
    }

    /// <summary>Feeds a first frame, then, once its response names a scene, the frames built from that token.</summary>
    private sealed class ReplyingReader(string first, StringWriter output, Func<string, string[]> then) : TextReader
    {
        private readonly Queue<string> lines = new([first]);
        private bool replied;

        public override string? ReadLine()
        {
            if (lines.TryDequeue(out var line)) return line;
            if (replied) return null;
            replied = true;
            // The request loop writes the view's response before it reads another frame.
            var deadline = DateTime.UtcNow.AddMinutes(1);
            string? token = null;
            while (token is null && DateTime.UtcNow < deadline)
            {
                var written = output.ToString().Split('\n').Skip(1).FirstOrDefault(text => text.Length > 0);
                if (written is not null)
                    token = JsonDocument.Parse(written).RootElement.GetProperty("result").GetProperty("sceneToken").GetString();
                else Thread.Sleep(5);
            }
            foreach (var next in then(token!)) lines.Enqueue(next);
            return lines.Dequeue();
        }
    }

    [Fact]
    public void ASceneWhoseShownVoxelsChangedOrWereDisposedIsNotMeshedAgain()
    {
        foreach (var model in new[]
                 {
                     // Changed after it was shown, and never shown again.
                     "using PicoGK;using System.Numerics;Library.Go(.5f,()=>{var shape=Voxels.voxSphere(Library.oLibrary(),Vector3.Zero,8f);Library.oViewer().Add(shape);shape.BoolAdd(Voxels.voxSphere(Library.oLibrary(),new Vector3(6,0,0),4f));});",
                     // Disposed when the model returned.
                     "using PicoGK;using System.Numerics;Library.Go(.5f,()=>{using var shape=Voxels.voxSphere(Library.oLibrary(),Vector3.Zero,8f);Library.oViewer().Add(shape);});",
                 })
        {
            Write("main.cs", model);
            var options = new JsonSerializerOptions(JsonSerializerDefaults.Web);
            using var output = new StringWriter();
            using var input = new ReplyingReader(
                JsonSerializer.Serialize(BuildRequest("view", new { adaptivity = .25, relax = false }), options),
                output,
                token =>
                [
                    JsonSerializer.Serialize(RemeshRequest("changed", new { sceneToken = token }), options),
                    JsonSerializer.Serialize(RemeshRequest("released", new { sceneToken = token }), options),
                ]);
            Assert.Equal(0, Program.Run(["--workspace", root, "--artifacts", Path.Combine(root, "artifacts"), "--parent-pid", Environment.ProcessId.ToString()],
                input, output, new StringWriter()));
            var responses = output.ToString().TrimEnd('\n').Split('\n').Skip(1).Select(line => JsonDocument.Parse(line).RootElement.Clone()).ToList();
            Assert.Equal("CS_TAU_SCENE_CHANGED", ErrorCode(responses[1]));
            // A scene that cannot be meshed again is released at once.
            Assert.Equal("CS_TAU_SCENE_RELEASED", ErrorCode(responses[2]));
        }
    }

    [Fact]
    public void AKeptSceneIsReleasedOnceAndAnUntrustedRevisionNeverQualifies()
    {
        Write("main.cs", "using PicoGK;using System.Numerics;Library.Go(.5f,()=>{var shape=Voxels.voxSphere(Library.oLibrary(),Vector3.Zero,8f);Library.oViewer().Add(shape);});");
        var compiled = CompilationService.Compile(root, "main.cs");
        var execution = ModelRunner.Execute(compiled, Path.Combine(root, "kept"), meshing: new MeshingOptions(.25f, false), retainScene: true);
        var scene = Assert.IsType<RetainedScene>(execution.Retained);
        var uniform = scene.Remesh(null)!;
        Assert.Null(uniform.Meshing);
        Assert.Equal(0, uniform.Timings.EntryPointInvoke);
        scene.Dispose();
        scene.Dispose();
        Assert.Throws<ObjectDisposedException>(() => scene.Remesh(null));
        // A build's scene passes through a handoff: released unless taken, and never kept by a worker about to recycle.
        var held = ModelRunner.Execute(compiled, Path.Combine(root, "held"), retainScene: true);
        var pending = new SceneHandoff(held);
        Assert.Equal(held.Retained!.Token, pending.Token);
        pending.Dispose();
        Assert.Null(pending.Token);
        Assert.Throws<ObjectDisposedException>(() => held.Retained!.Remesh(null));
        var recycling = ModelRunner.Execute(compiled, Path.Combine(root, "recycling"), retainScene: true);
        using (var handoff = new SceneHandoff(recycling with { RecycleAfterResponse = true })) Assert.Null(handoff.Token);
        Assert.Throws<ObjectDisposedException>(() => recycling.Retained!.Remesh(null));
        // A build that does not ask keeps nothing.
        Assert.Null(ModelRunner.Execute(compiled, Path.Combine(root, "plain")).Retained);

        using var library = new Library(1f);
        using var voxels = Voxels.voxSphere(library, System.Numerics.Vector3.Zero, 4f);
        var source = VoxelSource.Read(voxels);
        Assert.True(source.Unchanged());
        Assert.False((source with { Identity = source.Identity with { Trusted = false } }).Unchanged());
    }

    [Fact]
    public void AModelThatFailsAfterItsSceneFinishedKeepsNothing()
    {
        Write("main.cs", "using PicoGK;using System.Numerics;Library.Go(.5f,()=>{var shape=Voxels.voxSphere(Library.oLibrary(),Vector3.Zero,8f);Library.oViewer().Add(shape);});throw new System.InvalidOperationException(\"after\");");
        var responses = Frames(BuildRequest("view", new { adaptivity = .25, relax = false }), RemeshRequest("export", new { sceneToken = Placeholder }));
        Assert.True(responses[0].TryGetProperty("error", out _));
        Assert.Equal("CS_TAU_SCENE_RELEASED", ErrorCode(responses[1]));
    }
}

<div align="center">
  <img src="assets/icon.png" alt="Swaabie logo" width="96" height="96" />
  <h1>Swaabie</h1>
  <p>
    <strong>All your Kubernetes clusters in one desktop app.</strong>
  </p>
  <p>
    <img src="https://img.shields.io/badge/status-in%20development-F14748" alt="Status: in development" />
    <img src="https://img.shields.io/badge/version-0.1.0-12151A" alt="Version 0.1.0" />
    <img src="https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white" alt="Electron 45" />
    <img src="https://img.shields.io/badge/Vue-3-4FC08D?logo=vuedotjs&logoColor=white" alt="Vue 3" />
  </p>
</div>

<p align="center">
  <img src="docs/screenshot.png" alt="Swaabie with the cluster list and the overview of a cluster" width="100%" />
</p>

Swaabie shares its design, accounts and vault with its sibling tystie, the database tool.

## What it does

- **Several clusters**, imported from a kubeconfig (every context becomes a cluster), found in Google Cloud, AWS or Azure, or entered with server and token. Sorted by category, environment and favourites, and connected at the same time.
- **Overview** per cluster: what needs attention first, then load, namespaces and the latest warnings.
- **Observability** of the whole cluster and of single objects: CPU, memory, network, disks, restarts and how full volumes are, by node pool, node and workload, over time.
- **Findings** per cluster: problems, security, resilience and, for GKE, requests that are far above the usage of the last seven days. Grouped by check, each with what it means and what to do.
- **Cloud details:** project, region, zones and machines of the nodes, and for GKE release channel, maintenance window and end of support.
- **Why is it not running?** Pods, workloads and volume claims that hang say so in one sentence: image, missing ConfigMap or Secret, no room on the nodes, crash, memory, probes, quota and more, with the log lines and events behind it.
- **Map** of what belongs together, from the namespace over ingresses, services and workloads to pods and their configuration, with the places where it breaks. Also for a single object.
- **Search** over all connected clusters (`⇧⌘F`) by name, kind or image tag.
- **Helm releases** with chart, values, manifest, what each revision changed, and the way back. Rolling back needs the `helm` command line tool.
- **Access:** what you may do in a cluster. Actions you have no permission for are greyed out.
- **Upgrade check:** objects, charts and clients that still use API versions a newer Kubernetes no longer has.
- **Copilot** (optional) that answers questions about a cluster with the AI provider you choose. It only reads.
- **Every resource type** the cluster serves, custom resources included, with the columns `kubectl get` shows, CPU, memory and the fill level of volumes, filter and sorting. Lists update every 5 seconds. In the explorer, types can be pinned, and those without objects are hidden.
- **Objects** with a readable overview (a namespace shows what is in it), live logs, CPU, memory and pods over time against their requests, limits and autoscaler, YAML editor and events. Saving never overwrites a change someone else made meanwhile.
- **Managed by:** lists and objects show what looks after them: Argo CD, Flux, Pulumi, Terraform, Helm, External Secrets, cert-manager, the custom resource of an operator, or whatever the `app.kubernetes.io/managed-by` label names.
- **Rollouts:** what each version of a workload changed, and the way back to it.
- **Logs** live, of one pod, all pods of a workload or several of them in one view, and those from before the last restart.
- **Shell** in a container and **port forwards** to pods, services and workloads.
- **Actions:** apply YAML, scale, restart, roll back, delete, run and suspend cron jobs, cordon and drain nodes, also for many objects at once. Export objects as YAML that can be applied again.
- **Command palette** (`⌘K`), tabs, split view, light and dark, English and German.

## Safety

- Clusters and credentials are encrypted with your master password (scrypt, AES-256-GCM). Locking the vault disconnects every cluster.
- **Read only** per cluster blocks every change, shell and port forward, in the main process and not only in the UI.
- Clusters of a protected environment (production) get a coloured frame, ask before changes, and deleting means typing the name.
- Swaabie connects to your clusters only, and to a cloud account when you search it for clusters or, for GKE, open Observability: its history comes from Cloud Monitoring, the details of the cluster from Google's Kubernetes API. Findings, diagnoses and the upgrade check are worked out on your computer; of TLS secrets only the certificate is looked at. Your kubeconfig is read, never written.
- The **copilot** is off until you set it up. Then your questions and the cluster data it reads for them go to the provider you chose. Values of Secrets are never sent; passwords and tokens elsewhere are hidden where Swaabie recognises them, which cannot be guaranteed for every one.

## Sign-in

Tokens, client certificates, user name and password, and sign-in programs (`gke-gcloud-auth-plugin`, `aws`, `kubelogin` …). Those programs are not part of Swaabie and have to be installed.

Searching a cloud account uses the sign-in of its command line tool (`gcloud`, `aws`, `az`); Swaabie stores none of it. AKS clusters with Entra ID sign in through `kubelogin` with the sign-in of `az`.

## Development

```sh
npm install
npm start          # app with hot reload
npm run typecheck
npm run lint
npm run package    # app for this system, in out/
npm run make       # installers
```

| Folder             | Content                                                |
| ------------------ | ------------------------------------------------------ |
| `src/main/k8s`     | Connections, API requests, logs, shells, port forwards |
| `src/main/copilot` | AI providers, read tools and masking                   |
| `src/main/storage` | Encrypted vault and accounts                           |
| `src/renderer`     | Vue UI                                                 |
| `src/shared`       | Types and channels between both, translations          |

## License

MIT or Apache-2.0, at your choice.

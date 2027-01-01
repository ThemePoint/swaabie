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
- **Capacity:** whether more pods of a workload fit, and for each node whether its pods find room elsewhere when it fails. Worked out from requests, taints, affinity, spread and volumes; also shown before scaling and draining.
- **Cloud details:** project, region, zones and machines of the nodes, and for GKE release channel, maintenance window and end of support.
- **Why is it not running?** Pods, workloads and volume claims that hang say so in one sentence: image, missing ConfigMap or Secret, no room on the nodes, crash, memory, probes, quota and more, with the log lines and events behind it.
- **Map** of what belongs together, from the namespace over ingresses, services and workloads to pods and their configuration, with the places where it breaks. Also for a single object. On request it marks what NetworkPolicies restrict and services nobody may reach.
- **Network check:** who may talk to a pod, workload or service and where it may go, read from the NetworkPolicies, with a yes or no for a chosen pair and port and the policy that decides. It reads the rules and does not test the connection; Cilium, Calico and Admin policies are named but not counted.
- **NetworkPolicies** in plain words: which workloads one applies to, who may come in and where they may go. It warns when a policy selects no pod, blocks DNS or names a port nobody has.
- **Filters** in every list: by state, node, tool and label, or only what has a problem. They can be saved as a view.
- **Managed by:** the cluster page counts what Argo CD, Kargo, Flux, Pulumi, Terraform, Helm and operators look after, and what nobody does.
- **Search** over all connected clusters (`⇧⌘F`) by name, kind or image tag.
- **Views:** lists over several clusters, such as the failing pods in production, kept in the explorer.
- **Certificates** of all connected clusters by expiry date, with hosts an ingress serves but the certificate does not cover.
- **Helm releases** with chart, values, manifest, what each revision changed, and the way back. Rolling back needs the `helm` command line tool.
- **Access:** what you may do in a cluster. Actions you have no permission for are greyed out.
- **Upgrade check:** objects, charts and clients that still use API versions a newer Kubernetes no longer has.
- **Clean up:** ConfigMaps, Secrets and volumes nothing in the cluster names, finished jobs and ended pods, to be looked at and deleted together.
- **Copilot** (optional) that answers questions about a cluster with the AI provider you choose. It only reads.
- **Autoscalers:** HPA with every metric against its target, VPA with its advice against the current requests, and a warning when both work on the same resource. The advice can be applied to the workload after a preview. KEDA shows each trigger with its value and whether it is active, and what started the pods from zero.
- **Every resource type** the cluster serves, custom resources included, with the columns `kubectl get` shows, CPU, memory and the fill level of volumes, filter and sorting. Lists update every 5 seconds. In the explorer, types can be pinned, and those without objects are hidden.
- **Objects** with a readable overview (a namespace shows what is in it), live logs, CPU, memory and pods over time against their requests, limits and autoscaler, with a mark wherever an autoscaler acted and why, YAML editor and events. Saving never overwrites a change someone else made meanwhile.
- **ConfigMaps and Secrets** as a form with plain values, with who uses them and a restart of those after saving. Values an operator such as External Secrets sets are read-only.
- **Managed by:** lists and objects show what looks after them: Argo CD, Flux, Pulumi, Terraform, Helm, External Secrets, cert-manager, the custom resource of an operator, or whatever the `app.kubernetes.io/managed-by` label names. Pods count as managed by what looks after their workload.
- **Rollouts:** what each version of a workload changed, and the way back to it.
- **Logs** live, of one pod, all pods of a workload or several of them in one view, and those from before the last restart. Filter by level, show JSON and logfmt as columns, or group lines that say the same.
- **Shell** in a container and **port forwards** to pods, services and workloads. For images without a shell Swaabie adds a debug container to the running pod.
- **Argo CD and Flux:** state, source and revision of applications, kustomizations and Helm releases, which objects differ, and a button to sync. Objects link to what brought them.
- **Files** in a container: browse, preview text, download files and folders, upload by button or drag and drop. Works with what the image has (`sh`, `ls`, `cat`, `tar`) and says so when it has nothing.
- **Files on a volume:** open a volume claim through a pod that has it mounted. If none does, Swaabie offers to start a small helper pod that mounts it read-only and deletes it again afterwards.
- **Port forward profiles:** save running forwards under a name, across clusters, and start or stop them together. Forwards to services and workloads move to another ready pod when theirs goes away.
- **Actions:** apply YAML, scale, restart, roll back, delete, run and suspend cron jobs, pause and resume the scaling by KEDA, cordon and drain nodes, also for many objects at once. Export objects as YAML that can be applied again.
- **Command palette** (`⌘K`), tabs, split view, light and dark, English and German.

## Safety

- Clusters and credentials are encrypted with your master password (scrypt, AES-256-GCM). Locking the vault disconnects every cluster.
- **Read only** per cluster blocks every change, shell and port forward, in the main process and not only in the UI. Uploads are blocked too; looking at and downloading files stays possible and runs small read commands in the container.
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
